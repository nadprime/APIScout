import type { Endpoint } from './openapi';

export interface EndpointChunk {
  endpoint: Endpoint;
  text: string;
  tokens: string[];
  termCounts: Map<string, number>;
  vector: Map<string, number>;
}

export interface RankedEndpoint {
  endpoint: Endpoint;
  score: number;
  bm25Rank?: number;
  semanticRank?: number;
  explanation: string[];
}

const STOP_WORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'how', 'i',
  'in', 'is', 'it', 'me', 'of', 'on', 'or', 'the', 'to', 'with', 'would',
]);
const SYNONYMS: Record<string, string[]> = {
  auth: ['authentication', 'token', 'login', 'security'],
  authentication: ['auth', 'token', 'login', 'security'],
  create: ['add', 'new', 'post'],
  delete: ['remove', 'destroy'],
  edit: ['update', 'change', 'patch'],
  find: ['search', 'get', 'list', 'retrieve'],
  get: ['fetch', 'retrieve', 'find'],
  image: ['photo', 'picture', 'avatar'],
  photo: ['image', 'picture'],
  purchase: ['buy', 'order', 'checkout'],
  order: ['purchase', 'checkout'],
  user: ['account', 'customer', 'profile'],
  account: ['user', 'profile'],
};

function tokenize(text: string): string[] {
  const words = text
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .match(/[a-z0-9]+/g) ?? [];
  return words.flatMap((word) => {
    const parts = word.split(/(?<=\D)(?=\d)|(?<=\d)(?=\D)/).filter(Boolean);
    return parts.filter((part) => part.length > 1 && !STOP_WORDS.has(part));
  });
}

function endpointText(endpoint: Endpoint): string {
  const parameters = endpoint.parameters
    .map((parameter) => `${String(parameter.name ?? '')} ${String(parameter.description ?? '')}`)
    .join(' ');
  const request = endpoint.requestSchema && typeof endpoint.requestSchema === 'object'
    ? JSON.stringify(endpoint.requestSchema)
    : '';
  const response = endpoint.responseSchema && typeof endpoint.responseSchema === 'object'
    ? JSON.stringify(endpoint.responseSchema)
    : '';
  return [
    endpoint.method, endpoint.path, endpoint.operationId, endpoint.summary,
    endpoint.description, ...endpoint.tags, parameters, request, response,
  ].join(' ');
}

function makeVector(tokens: string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const token of tokens) {
    counts.set(`w:${token}`, (counts.get(`w:${token}`) ?? 0) + 1);
    for (let index = 0; index < token.length - 2; index += 1) {
      const gram = token.slice(index, index + 3);
      counts.set(`g:${gram}`, (counts.get(`g:${gram}`) ?? 0) + 0.35);
    }
  }
  const norm = Math.sqrt([...counts.values()].reduce((sum, value) => sum + value * value, 0)) || 1;
  return new Map([...counts].map(([term, value]) => [term, value / norm]));
}

export function buildEndpointChunks(endpoints: Endpoint[]): EndpointChunk[] {
  return endpoints.map((endpoint) => {
    const text = endpointText(endpoint);
    const tokens = tokenize(text);
    const termCounts = new Map<string, number>();
    for (const token of tokens) termCounts.set(token, (termCounts.get(token) ?? 0) + 1);
    return { endpoint, text, tokens, termCounts, vector: makeVector(tokens) };
  });
}

function cosine(query: Map<string, number>, document: Map<string, number>): number {
  let dot = 0;
  for (const [term, weight] of query) dot += weight * (document.get(term) ?? 0);
  return dot;
}

function expandQuery(tokens: string[]): string[] {
  return [...new Set(tokens.flatMap((token) => [token, ...(SYNONYMS[token] ?? [])]))];
}

export function searchEndpoints(chunks: EndpointChunk[], query: string, limit = 8): RankedEndpoint[] {
  const queryTokens = tokenize(query);
  if (!queryTokens.length || !chunks.length) return [];
  const expandedTokens = expandQuery(queryTokens);
  const averageLength = chunks.reduce((sum, chunk) => sum + chunk.tokens.length, 0) / chunks.length || 1;
  const documentFrequency = new Map<string, number>();
  for (const term of new Set(expandedTokens)) {
    documentFrequency.set(term, chunks.filter((chunk) => chunk.termCounts.has(term)).length);
  }
  const idf = (term: string): number =>
    Math.log(1 + (chunks.length - (documentFrequency.get(term) ?? 0) + 0.5) / ((documentFrequency.get(term) ?? 0) + 0.5));

  const bm25 = chunks.map((chunk) => {
    const length = chunk.tokens.length;
    let score = 0;
    for (const token of queryTokens) {
      const terms = [token, ...(SYNONYMS[token] ?? [])];
      for (const term of terms) {
        const frequency = chunk.termCounts.get(term) ?? 0;
        if (!frequency) continue;
        const k1 = 1.5;
        const b = 0.75;
        score += idf(term) * (frequency * (k1 + 1)) /
          (frequency + k1 * (1 - b + b * length / averageLength));
      }
    }
    return { endpoint: chunk.endpoint, score };
  }).sort((a, b) => b.score - a.score);

  const queryVector = makeVector(expandedTokens);
  const semantic = chunks
    .map((chunk) => ({ endpoint: chunk.endpoint, score: cosine(queryVector, chunk.vector) }))
    .sort((a, b) => b.score - a.score);

  const ranks = new Map<string, { score: number; bm25Rank?: number; semanticRank?: number }>();
  const rankWeight = 60;
  bm25.forEach((result, index) => {
    if (result.score <= 0) return;
    ranks.set(result.endpoint.id, { score: 1 / (rankWeight + index + 1), bm25Rank: index + 1 });
  });
  semantic.forEach((result, index) => {
    if (result.score <= 0) return;
    const existing = ranks.get(result.endpoint.id) ?? { score: 0 };
    ranks.set(result.endpoint.id, {
      ...existing,
      score: existing.score + 1 / (rankWeight + index + 1),
      semanticRank: index + 1,
    });
  });

  const querySet = new Set(queryTokens);
  return chunks
    .map((chunk) => {
      const rank = ranks.get(chunk.endpoint.id);
      if (!rank) return undefined;
      const matched = [...querySet].filter((term) => chunk.termCounts.has(term));
      const explanation: string[] = [];
      if (rank.bm25Rank) explanation.push(`Keyword match #${rank.bm25Rank}`);
      if (rank.semanticRank) explanation.push(`Semantic match #${rank.semanticRank}`);
      if (matched.length) explanation.push(`Matched: ${matched.slice(0, 4).join(', ')}`);
      return { endpoint: chunk.endpoint, ...rank, explanation };
    })
    .filter((result): result is RankedEndpoint => result !== undefined)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}
