import { parseDocument } from 'yaml';

export type JsonObject = Record<string, unknown>;

export interface Endpoint {
  id: string;
  method: string;
  path: string;
  operationId: string;
  summary: string;
  description: string;
  tags: string[];
  parameters: JsonObject[];
  requestSchema: unknown;
  responseSchema: unknown;
  responseCode: string;
  security: JsonObject[];
  sourceRefs: string[];
  raw: JsonObject;
}

export interface ParsedSpec {
  title: string;
  version: string;
  specVersion: 'OpenAPI 3' | 'Swagger 2';
  endpointCount: number;
  schemaCount: number;
  endpoints: Endpoint[];
  raw: JsonObject;
}

const HTTP_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'options', 'head', 'trace']);
const isObject = (value: unknown): value is JsonObject =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

function readPointer(root: unknown, ref: string): unknown {
  if (!ref.startsWith('#/')) return undefined;
  return ref
    .slice(2)
    .split('/')
    .map((part) => part.replace(/~1/g, '/').replace(/~0/g, '~'))
    .reduce<unknown>((current, part) => (isObject(current) || Array.isArray(current) ? current[part as keyof typeof current] : undefined), root);
}

function validateInternalRefs(root: JsonObject): void {
  const visited = new WeakSet<object>();
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (!isObject(value) || visited.has(value)) return;
    visited.add(value);
    const ref = typeof value.$ref === 'string' ? value.$ref : undefined;
    if (ref?.startsWith('#/')) {
      const target = readPointer(root, ref);
      if (target === undefined) throw new Error(`Unresolved internal reference: ${ref}`);
      visit(target);
    }
    Object.entries(value).forEach(([key, child]) => {
      if (key !== '$ref') visit(child);
    });
  };
  visit(root);
}

function resolveNode(
  value: unknown,
  root: JsonObject,
  activeRefs: Set<string>,
  sourceRefs: Set<string>,
): unknown {
  if (Array.isArray(value)) return value.map((item) => resolveNode(item, root, activeRefs, sourceRefs));
  if (!isObject(value)) return value;

  const ref = typeof value.$ref === 'string' ? value.$ref : undefined;
  if (ref?.startsWith('#/')) {
    sourceRefs.add(ref);
    const target = readPointer(root, ref);
    if (target === undefined) throw new Error(`Unresolved internal reference: ${ref}`);
    if (activeRefs.has(ref)) return value;
    const nextActive = new Set(activeRefs).add(ref);
    const resolved = resolveNode(target, root, nextActive, sourceRefs);
    const siblings = Object.fromEntries(Object.entries(value).filter(([key]) => key !== '$ref'));
    return Object.keys(siblings).length && isObject(resolved)
      ? { ...resolved, ...resolveNode(siblings, root, nextActive, sourceRefs) as JsonObject }
      : resolved;
  }

  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => [key, resolveNode(child, root, activeRefs, sourceRefs)]),
  );
}

function resolvePathItem(value: JsonObject, root: JsonObject, sourceRefs: Set<string>): JsonObject {
  let current: unknown = value;
  const activeRefs = new Set<string>();
  while (isObject(current) && typeof current.$ref === 'string') {
    const ref = current.$ref;
    if (!ref.startsWith('#/')) throw new Error(`External path item references are not supported: ${ref}`);
    if (activeRefs.has(ref)) throw new Error(`Circular path item reference: ${ref}`);
    activeRefs.add(ref);
    sourceRefs.add(ref);
    const target = readPointer(root, ref);
    if (!isObject(target)) throw new Error(`Unresolved path item reference: ${ref}`);
    const siblings = Object.fromEntries(Object.entries(current).filter(([key]) => key !== '$ref'));
    current = { ...target, ...siblings };
  }
  if (!isObject(current)) throw new Error('A path item reference did not resolve to an object.');
  return current;
}

function firstJsonSchema(value: unknown): unknown {
  if (!isObject(value)) return undefined;
  const content = value.content;
  if (isObject(content)) {
    const jsonContent = content['application/json'] ?? Object.values(content)[0];
    if (isObject(jsonContent)) return jsonContent.schema;
  }
  return value.schema;
}

function normalizeSecurity(value: unknown, inherited: unknown): JsonObject[] {
  const security = value ?? inherited;
  return Array.isArray(security) ? security.filter(isObject) : [];
}

function extractEndpoint(
  path: string,
  method: string,
  operationValue: unknown,
  pathItemValue: unknown,
  raw: JsonObject,
): Endpoint {
  const refs = new Set<string>();
  const resolvedPathItem = resolveNode(pathItemValue, raw, new Set(), refs);
  const resolvedOperation = resolveNode(operationValue, raw, new Set(), refs);
  if (!isObject(resolvedPathItem) || !isObject(resolvedOperation)) {
    throw new Error(`Could not resolve ${method.toUpperCase()} ${path}`);
  }

  const parameters = [
    ...(Array.isArray(resolvedPathItem.parameters) ? resolvedPathItem.parameters : []),
    ...(Array.isArray(resolvedOperation.parameters) ? resolvedOperation.parameters : []),
  ].filter(isObject);

  const requestBody = isObject(resolvedOperation.requestBody) ? resolvedOperation.requestBody : undefined;
  const swaggerBody = parameters.find((parameter) => parameter.in === 'body');
  const bodySchema = requestBody ? firstJsonSchema(requestBody) : swaggerBody?.schema;
  const responses = isObject(resolvedOperation.responses) ? resolvedOperation.responses : {};
  const responseEntry = Object.entries(responses).find(([code]) => /^2\d\d$/.test(code))
    ?? Object.entries(responses).find(([code]) => code.toLowerCase() === 'default');
  const response = responseEntry?.[1];
  const requestSchema = bodySchema === undefined
    ? undefined
    : resolveNode(bodySchema, raw, new Set(), refs);
  const responseSchema = response === undefined
    ? undefined
    : resolveNode(firstJsonSchema(response), raw, new Set(), refs);
  const tags = Array.isArray(resolvedOperation.tags)
    ? resolvedOperation.tags.filter((tag): tag is string => typeof tag === 'string')
    : [];
  const summary = typeof resolvedOperation.summary === 'string' ? resolvedOperation.summary : '';
  const description = typeof resolvedOperation.description === 'string' ? resolvedOperation.description : '';

  return {
    id: `${method.toUpperCase()} ${path}`,
    method: method.toUpperCase(),
    path,
    operationId: typeof resolvedOperation.operationId === 'string' ? resolvedOperation.operationId : '',
    summary,
    description,
    tags,
    parameters: parameters.filter((parameter) => parameter.in !== 'body'),
    requestSchema,
    responseSchema,
    responseCode: responseEntry?.[0] ?? '',
    security: normalizeSecurity(resolvedOperation.security, raw.security),
    sourceRefs: [...refs],
    raw: resolvedOperation,
  };
}

export function parseOpenApiText(text: string, fileName: string): ParsedSpec {
  let document: unknown;
  const extension = fileName.toLowerCase().split('.').pop();
  if (extension === 'yaml' || extension === 'yml') {
    const parsed = parseDocument(text, { uniqueKeys: true });
    if (parsed.errors.length) throw new Error(parsed.errors.map((error) => error.message).join('; '));
    document = parsed.toJS();
  } else {
    try {
      document = JSON.parse(text);
    } catch (error) {
      throw new Error(`Invalid JSON: ${error instanceof Error ? error.message : 'could not parse file'}`);
    }
  }

  if (!isObject(document)) throw new Error('The specification must contain a JSON or YAML object.');
  const isOpenApi = typeof document.openapi === 'string' && document.openapi.startsWith('3.');
  const isSwagger = document.swagger === '2.0';
  if (!isOpenApi && !isSwagger) {
    throw new Error('Unsupported specification. Use OpenAPI 3.x or Swagger 2.0.');
  }
  validateInternalRefs(document);
  if (!isObject(document.info) || !isObject(document.paths)) {
    throw new Error('The specification must include an info object and a paths object.');
  }
  const pathEntries = Object.entries(document.paths);
  if (pathEntries.length === 0) throw new Error('No API paths were found in this specification.');

  const endpoints: Endpoint[] = [];
  for (const [path, pathItemValue] of pathEntries) {
    if (!isObject(pathItemValue)) continue;
    const pathRefs = new Set<string>();
    const pathItem = resolvePathItem(pathItemValue, document, pathRefs);
    for (const [method, operation] of Object.entries(pathItem)) {
      if (HTTP_METHODS.has(method.toLowerCase()) && isObject(operation)) {
        const endpoint = extractEndpoint(path, method, operation, pathItem, document);
        endpoint.sourceRefs = [...new Set([...pathRefs, ...endpoint.sourceRefs])];
        endpoints.push(endpoint);
      }
    }
  }
  if (endpoints.length === 0) throw new Error('No HTTP operations were found under paths.');

  const info = document.info;
  const components = isObject(document.components) ? document.components : {};
  const schemas = isOpenApi
    ? components.schemas
    : document.definitions;

  return {
    title: typeof info.title === 'string' ? info.title : fileName,
    version: typeof info.version === 'string' ? info.version : 'unspecified',
    specVersion: isOpenApi ? 'OpenAPI 3' : 'Swagger 2',
    endpointCount: endpoints.length,
    schemaCount: isObject(schemas) ? Object.keys(schemas).length : 0,
    endpoints,
    raw: document,
  };
}

export function getAuthLabel(endpoint: Endpoint, spec: ParsedSpec): string {
  const inherited = endpoint.security;
  if (inherited.length === 0) {
    if (Array.isArray(endpoint.raw.security)) return 'None';
    const hasGlobalSecurity = Array.isArray(spec.raw.security) && spec.raw.security.length > 0;
    return hasGlobalSecurity ? 'Inherited security' : 'None';
  }
  const components = isObject(spec.raw.components) ? spec.raw.components : {};
  const schemes = isObject(components.securitySchemes)
    ? components.securitySchemes
    : isObject(spec.raw.securityDefinitions) ? spec.raw.securityDefinitions : {};
  return inherited
    .flatMap((scheme) => Object.keys(scheme))
    .map((name) => {
      const definition = schemes[name];
      return isObject(definition) && typeof definition.scheme === 'string'
        ? definition.scheme.toLowerCase() === 'bearer' ? 'Bearer token' : definition.scheme
        : isObject(definition) && typeof definition.type === 'string' ? definition.type : name;
    })
    .join(' · ') || 'Configured';
}
