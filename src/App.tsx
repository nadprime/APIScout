import { useMemo, useRef, useState } from 'react';
import {
  Activity, ArrowRight, ArrowUpRight, Braces, Check, CheckCircle2,
  ChevronDown, ChevronRight, CircleHelp, Clock3, Command, Database,
  FileCode2, FileJson2, FileUp, Fingerprint, GitBranch, Layers2, LoaderCircle,
  LockKeyhole, Menu, MessageSquareText, Search, ShieldCheck, Sparkles, Upload,
  X, Zap,
} from 'lucide-react';
import type { Endpoint, ParsedSpec } from './lib/openapi';
import { getAuthLabel, parseOpenApiText } from './lib/openapi';
import { buildEndpointChunks, searchEndpoints, type EndpointChunk, type RankedEndpoint } from './lib/search';

const SAMPLE_SPEC = `openapi: 3.0.3
info:
  title: Northstar Commerce API
  version: 1.4.0
  description: API for catalog, customer profiles, and order fulfillment.
servers:
  - url: https://api.northstar.example/v1
security:
  - bearerAuth: []
paths:
  /products:
    get:
      operationId: listProducts
      summary: Search the product catalog
      description: Browse products by keyword, category, or price range.
      tags: [Catalog]
      parameters:
        - name: q
          in: query
          description: Search by product name or keyword
          schema: { type: string }
        - name: category
          in: query
          description: Filter by product category
          schema: { type: string }
      responses:
        '200':
          description: Matching products
          content:
            application/json:
              schema:
                type: array
                items: { $ref: '#/components/schemas/Product' }
  /products/{productId}:
    get:
      operationId: getProduct
      summary: Get a product by ID
      tags: [Catalog]
      parameters:
        - name: productId
          in: path
          required: true
          schema: { type: string }
      responses:
        '200':
          description: Product details
          content:
            application/json:
              schema: { $ref: '#/components/schemas/Product' }
  /orders:
    post:
      operationId: createOrder
      summary: Create a customer order
      description: Place an order with one or more products.
      tags: [Orders]
      requestBody:
        required: true
        content:
          application/json:
            schema: { $ref: '#/components/schemas/CreateOrder' }
      responses:
        '201':
          description: Order created
          content:
            application/json:
              schema: { $ref: '#/components/schemas/Order' }
  /orders/{orderId}:
    get:
      operationId: getOrder
      summary: Retrieve order status
      tags: [Orders]
      parameters:
        - name: orderId
          in: path
          required: true
          schema: { type: string }
      responses:
        '200':
          description: Order and delivery details
          content:
            application/json:
              schema: { $ref: '#/components/schemas/Order' }
  /customers/{customerId}:
    get:
      operationId: getCustomer
      summary: Get a customer profile
      tags: [Customers]
      parameters:
        - name: customerId
          in: path
          required: true
          schema: { type: string }
      responses:
        '200':
          description: Customer profile
          content:
            application/json:
              schema: { $ref: '#/components/schemas/Customer' }
components:
  securitySchemes:
    bearerAuth:
      type: http
      scheme: bearer
  schemas:
    Product:
      type: object
      required: [id, name, price]
      properties:
        id: { type: string, example: prod_123 }
        name: { type: string, example: Trail Backpack }
        price: { type: number, format: float }
        category: { type: string }
    CreateOrder:
      type: object
      required: [items]
      properties:
        items:
          type: array
          items:
            type: object
            properties:
              productId: { type: string }
              quantity: { type: integer, minimum: 1 }
    Order:
      type: object
      properties:
        id: { type: string }
        status: { type: string, enum: [pending, shipped, delivered] }
        items:
          type: array
          items: { $ref: '#/components/schemas/Product' }
    Customer:
      type: object
      properties:
        id: { type: string }
        email: { type: string, format: email }
        name: { type: string }
`;

const MAX_SPEC_SIZE_MB = 5;
type PipelineStage = 'idle' | 'validating' | 'extracting' | 'chunking' | 'indexing' | 'ready' | 'error';
interface LogEntry { message: string; time: string; kind: 'success' | 'info' | 'error' }
const timestamp = () => new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

function MethodBadge({ method }: { method: string }) {
  return <span className={`method method-${method.toLowerCase()}`}>{method}</span>;
}

function jsonLabel(value: unknown): string {
  return value === undefined ? 'Not defined in this specification' : JSON.stringify(value, null, 2);
}

function DetailPanel({ endpoint, spec, onClose }: { endpoint: Endpoint; spec: ParsedSpec; onClose: () => void }) {
  const requestParameters = endpoint.parameters.filter((parameter) =>
    ['query', 'path', 'header', 'cookie'].includes(String(parameter.in)),
  );
  return (
    <aside className="detail-panel">
      <div className="detail-heading">
        <div>
          <div className="eyebrow"><span className="eyebrow-dot" /> ENDPOINT DETAILS</div>
          <h2>{endpoint.summary || endpoint.operationId || endpoint.path}</h2>
        </div>
        <button className="icon-button" aria-label="Close endpoint details" onClick={onClose}><X size={17} /></button>
      </div>
      <div className="detail-route"><MethodBadge method={endpoint.method} /><code>{endpoint.path}</code></div>
      {endpoint.description && <p className="detail-description">{endpoint.description}</p>}
      <div className="detail-meta">
        <div><span>AUTHENTICATION</span><strong><LockKeyhole size={13} />{getAuthLabel(endpoint, spec)}</strong></div>
        <div><span>OPERATION ID</span><strong className="mono">{endpoint.operationId || '—'}</strong></div>
        <div><span>SUCCESS RESPONSE</span><strong className="mono">{endpoint.responseCode || '—'}</strong></div>
      </div>
      {requestParameters.length > 0 && (
        <section className="detail-section">
          <div className="section-title"><span>Parameters</span><small>{requestParameters.length}</small></div>
          <div className="parameter-table">
            {requestParameters.map((parameter, index) => (
              <div className="parameter-row" key={`${String(parameter.name)}-${index}`}>
                <div><code>{String(parameter.name ?? 'unnamed')}</code>{Boolean(parameter.required) && <span className="required">required</span>}</div>
                <small>{String(parameter.in)} · {String((parameter.schema as Record<string, unknown> | undefined)?.type ?? 'any')}</small>
                {typeof parameter.description === 'string' && <p>{parameter.description}</p>}
              </div>
            ))}
          </div>
        </section>
      )}
      <section className="detail-section">
        <div className="section-title"><span>Request body schema</span><Braces size={14} /></div>
        <pre className="schema-code">{jsonLabel(endpoint.requestSchema)}</pre>
      </section>
      <section className="detail-section">
        <div className="section-title"><span>Response schema</span><Braces size={14} /></div>
        <pre className="schema-code">{jsonLabel(endpoint.responseSchema)}</pre>
      </section>
      <section className="detail-section">
        <div className="section-title"><span>Source references</span><GitBranch size={14} /></div>
        {endpoint.sourceRefs.length
          ? <div className="ref-list">{endpoint.sourceRefs.map((ref) => <code key={ref}>{ref}</code>)}</div>
          : <p className="muted-copy">No internal references used.</p>}
      </section>
    </aside>
  );
}

function App() {
  const fileInput = useRef<HTMLInputElement>(null);
  const [spec, setSpec] = useState<ParsedSpec | null>(null);
  const [fileName, setFileName] = useState('');
  const [chunks, setChunks] = useState<EndpointChunk[]>([]);
  const [stage, setStage] = useState<PipelineStage>('idle');
  const [progress, setProgress] = useState(0);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<RankedEndpoint[]>([]);
  const [selectedEndpoint, setSelectedEndpoint] = useState<Endpoint | null>(null);
  const [dragging, setDragging] = useState(false);
  const [activeFilter, setActiveFilter] = useState('All endpoints');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const ready = stage === 'ready';

  const filters = useMemo(() => ['All endpoints', ...new Set(spec?.endpoints.flatMap((endpoint) => endpoint.tags) ?? [])], [spec]);
  const visibleEndpoints = useMemo(() => {
    if (activeFilter === 'All endpoints' || !spec) return spec?.endpoints ?? [];
    return spec.endpoints.filter((endpoint) => endpoint.tags.includes(activeFilter));
  }, [activeFilter, spec]);

  const addLog = (message: string, kind: LogEntry['kind'] = 'success') =>
    setLogs((current) => [{ message, time: timestamp(), kind }, ...current].slice(0, 30));

  async function runPipeline(text: string, name: string) {
    setStage('validating');
    setProgress(8);
    setResults([]);
    setSelectedEndpoint(null);
    addLog(`Reading ${name}`, 'info');
    try {
      await new Promise((resolve) => window.setTimeout(resolve, 180));
      const parsed = parseOpenApiText(text, name);
      setProgress(30);
      addLog(`${parsed.specVersion} ${parsed.version} validated · ${parsed.title}`);
      setStage('extracting');
      await new Promise((resolve) => window.setTimeout(resolve, 180));
      setProgress(54);
      addLog(`Extracted ${parsed.endpointCount} operations and resolved internal references`);
      setStage('chunking');
      await new Promise((resolve) => window.setTimeout(resolve, 180));
      const endpointChunks = buildEndpointChunks(parsed.endpoints);
      setProgress(76);
      addLog(`Created ${endpointChunks.length} reference-aware endpoint chunks`);
      setStage('indexing');
      await new Promise((resolve) => window.setTimeout(resolve, 180));
      setSpec(parsed);
      setChunks(endpointChunks);
      setFileName(name);
      setQuery('');
      setResults([]);
      setActiveFilter('All endpoints');
      setProgress(100);
      addLog(`Built BM25 and local semantic indexes · ${parsed.schemaCount} schemas`);
      setStage('ready');
    } catch (error) {
      setStage('error');
      setProgress(0);
      addLog(error instanceof Error ? error.message : 'The pipeline could not process this specification.', 'error');
    }
  }

  async function handleFile(file?: File) {
    if (!file) return;
    if (!/\.(json|ya?ml)$/i.test(file.name)) {
      setStage('error');
      addLog('Choose an OpenAPI JSON, YAML, or YML file.', 'error');
      return;
    }
    if (file.size > MAX_SPEC_SIZE_MB * 1024 * 1024) {
      setStage('error');
      addLog(`This file is larger than the ${MAX_SPEC_SIZE_MB} MB limit.`, 'error');
      return;
    }
    try {
      await runPipeline(await file.text(), file.name);
    } catch (error) {
      setStage('error');
      addLog(error instanceof Error ? error.message : 'Could not read the selected file.', 'error');
    }
  }

  function submitSearch(event: React.FormEvent) {
    event.preventDefault();
    if (!ready || !query.trim()) return;
    const ranked = searchEndpoints(chunks, query.trim());
    setResults(ranked);
    addLog(`Searched ${chunks.length} chunks with hybrid retrieval · ${ranked.length} matches`, 'info');
  }

  const currentEndpoints = query.trim() && results.length ? results.map((result) => result.endpoint) : visibleEndpoints;
  const resultMap = new Map(results.map((result) => [result.endpoint.id, result]));

  return (
    <div className="app-shell">
      <header className="topbar">
        <a className="brand" href="#" aria-label="APIScout home">
          <span className="brand-mark"><Activity size={17} strokeWidth={2.5} /></span>
          <span>api<span className="brand-accent">scout</span></span>
          <span className="brand-beta">BETA</span>
        </a>
        <div className="topbar-center"><span className="local-indicator" /> Runs locally in your browser</div>
        <div className="topbar-right">
          <span className="version-pill">v0.1.0</span>
          <button className="icon-button help-button" aria-label="About APIScout" title="Upload an OpenAPI or Swagger specification to get started"><CircleHelp size={17} /></button>
          <button className="icon-button mobile-menu-button" aria-label="Toggle activity panel" onClick={() => setMobileMenuOpen((open) => !open)}><Menu size={18} /></button>
        </div>
      </header>

      <div className={`workspace ${selectedEndpoint ? 'has-detail' : ''}`}>
        <aside className={`sidebar ${mobileMenuOpen ? 'sidebar-open' : ''}`}>
          <div className="sidebar-overline">WORKSPACE</div>
          <div className="workspace-card">
            <div className="workspace-icon"><Braces size={16} /></div>
            <div className="workspace-info"><strong>{spec?.title ?? 'Your workspace'}</strong><span>{spec ? `${spec.specVersion} · v${spec.version}` : 'No specification loaded'}</span></div>
            <ChevronDown size={14} className="workspace-chevron" />
          </div>
          <div className="sidebar-overline sidebar-section-label">DISCOVERY</div>
          <button className={`nav-link ${ready ? 'nav-active' : ''}`} onClick={() => setMobileMenuOpen(false)}><Search size={16} /><span>Find an endpoint</span><span className="nav-shortcut"><Command size={10} /> K</span></button>
          <div className="sidebar-overline sidebar-section-label source-label">SPECIFICATION</div>
          {spec ? (
            <div className="loaded-spec">
              <FileJson2 size={16} />
              <span><strong>{fileName}</strong><small>{spec.endpointCount} operations · {spec.schemaCount} schemas</small></span>
              <CheckCircle2 size={14} className="success-icon" />
            </div>
          ) : (
            <button className="nav-link" onClick={() => fileInput.current?.click()}><FileCode2 size={16} /><span>Upload a spec</span><ArrowUpRight size={14} className="nav-end-icon" /></button>
          )}
          {spec && (
            <>
              <div className="sidebar-overline sidebar-section-label endpoints-label">ENDPOINTS <span>{spec.endpointCount}</span></div>
              <div className="endpoint-nav">
                {spec.endpoints.slice(0, 8).map((endpoint) => (
                  <button key={endpoint.id} className="endpoint-nav-item" onClick={() => setSelectedEndpoint(endpoint)}>
                    <MethodBadge method={endpoint.method} /><code>{endpoint.path}</code>
                  </button>
                ))}
                {spec.endpointCount > 8 && <span className="more-endpoints">+{spec.endpointCount - 8} more</span>}
              </div>
            </>
          )}
          <div className="sidebar-bottom">
            <div className="privacy-card"><ShieldCheck size={15} /><span><strong>Your specs stay private</strong><small>Everything runs locally. No uploads.</small></span></div>
            <div className="profile-row"><span className="profile-avatar">A</span><span><strong>Local session</strong><small>Browser-only workspace</small></span><ChevronDown size={14} /></div>
          </div>
        </aside>

        <main className="main-content">
          <div className="page-heading">
            <div><div className="breadcrumbs">Workspace <ChevronRight size={13} /> API Discovery</div><h1>Find the right endpoint<span>.</span></h1><p>Ask in plain English. Get the exact API operation, with context.</p></div>
            <div className="heading-actions"><span className="secure-badge"><LockKeyhole size={12} /> PRIVATE BY DESIGN</span></div>
          </div>

          {!spec && (
            <section className={`upload-card ${dragging ? 'upload-dragging' : ''}`} onDragOver={(event) => { event.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={(event) => { event.preventDefault(); setDragging(false); void handleFile(event.dataTransfer.files[0]); }}>
              <div className="upload-top"><div className="upload-icon"><FileUp size={19} /></div><div><h2>Start with your API spec</h2><p>Drop a file here, or choose one from your device.</p></div><div className="file-types"><span>JSON</span><span>YAML</span></div></div>
              <div className="upload-bottom"><button className="button-primary" onClick={() => fileInput.current?.click()}><Upload size={15} /> Choose a file <ArrowRight size={14} /></button><span>OpenAPI 3.x or Swagger 2.0 <span className="dot-separator">·</span> up to 5 MB</span><button className="sample-link" onClick={() => void runPipeline(SAMPLE_SPEC, 'northstar-commerce.yaml')}>Try a sample spec <ArrowUpRight size={13} /></button></div>
            </section>
          )}

          {spec && (
            <>
              <section className="search-card">
                <div className="search-card-title"><span className="search-orb"><Sparkles size={16} /></span><div><strong>What are you building?</strong><small>Describe what your app needs to do</small></div><span className="hybrid-label"><span /> HYBRID SEARCH</span></div>
                <form className="search-form" onSubmit={submitSearch}>
                  <Search size={18} className="search-form-icon" />
                  <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="e.g. Find an endpoint to create a new order..." aria-label="Describe the API endpoint you need" />
                  <button className="search-submit" type="submit" disabled={!query.trim()}><span>Search endpoints</span><ArrowRight size={15} /></button>
                </form>
                <div className="prompt-suggestions"><span>TRY</span>{['Search products by category', 'Create a customer order', 'Get order delivery status'].map((suggestion) => <button key={suggestion} onClick={() => setQuery(suggestion)}>{suggestion}</button>)}</div>
              </section>

              <div className="results-toolbar"><div className="results-title"><span className="results-heading">{query.trim() && results.length ? 'Best matches' : 'Your endpoints'}</span><span className="count-pill">{query.trim() && results.length ? results.length : visibleEndpoints.length}</span></div><div className="filter-actions"><span className="sort-label"><Zap size={12} /> RANKED BY RELEVANCE</span><button className="filter-button" onClick={() => setActiveFilter(filters[(filters.indexOf(activeFilter) + 1) % filters.length])}>{activeFilter}<ChevronDown size={13} /></button></div></div>
              {query.trim() && results.length === 0 ? (
                <div className="empty-search"><Search size={20} /><strong>No matching endpoints</strong><span>Try describing the action, resource, or data you need.</span></div>
              ) : (
                <div className="endpoint-list">
                  {currentEndpoints.map((endpoint, index) => {
                    const match = resultMap.get(endpoint.id);
                    return (
                      <button key={endpoint.id} className={`endpoint-card ${selectedEndpoint?.id === endpoint.id ? 'endpoint-selected' : ''}`} onClick={() => setSelectedEndpoint(endpoint)}>
                        <div className="endpoint-card-top"><div className="endpoint-route"><MethodBadge method={endpoint.method} /><code>{endpoint.path}</code></div><ArrowUpRight size={15} className="endpoint-arrow" /></div>
                        <h3>{endpoint.summary || endpoint.operationId || 'Untitled operation'}</h3>
                        <p>{endpoint.description || 'No description provided in the API specification.'}</p>
                        <div className="endpoint-card-footer"><div className="endpoint-tags">{endpoint.tags.map((tag) => <span className="tag" key={tag}>{tag}</span>)}{endpoint.sourceRefs.length > 0 && <span className="tag ref-tag"><GitBranch size={11} /> {endpoint.sourceRefs.length} refs</span>}</div>
                          {match ? <div className="match-reasons">{match.explanation.slice(0, 2).map((reason) => <span key={reason}><Check size={11} />{reason}</span>)}</div> : <span className="operation-id">{endpoint.operationId || 'Operation'}</span>}</div>
                        {match && <div className="rank-track"><span style={{ width: `${Math.min(100, 25 + match.score * 1800)}%` }} /></div>}
                        {index === 0 && Boolean(match) && <span className="best-match-label"><Sparkles size={11} /> BEST MATCH</span>}
                      </button>
                    );
                  })}
                  {!currentEndpoints.length && <div className="empty-search"><Database size={20} /><strong>No endpoints in this group</strong><span>Choose another tag filter to view operations.</span></div>}
                </div>
              )}
            </>
          )}

          {!spec && (
            <div className="getting-started"><div className="getting-title"><span className="step-sparkle"><Sparkles size={14} /></span><span>YOUR WORKFLOW</span><span className="workflow-line" /></div><div className="workflow-steps"><div className="workflow-step"><span className="step-number">01</span><span className="step-icon"><Upload size={15} /></span><strong>Upload your spec</strong><small>JSON or YAML. Your file stays on this device.</small></div><ArrowRight size={15} className="workflow-arrow" /><div className="workflow-step"><span className="step-number">02</span><span className="step-icon"><Layers2 size={15} /></span><strong>Build the indexes</strong><small>We resolve references and map your endpoints.</small></div><ArrowRight size={15} className="workflow-arrow" /><div className="workflow-step"><span className="step-number">03</span><span className="step-icon"><MessageSquareText size={15} /></span><strong>Find what you need</strong><small>Search naturally. Get ranked, explained results.</small></div></div></div>
          )}

          <footer className="page-footer"><span><span className="footer-status" /> {ready ? `${spec?.endpointCount} endpoints indexed` : 'Ready when you are'}</span><span>APISCOUT <span className="footer-dot">·</span> LOCAL-FIRST API DISCOVERY</span></footer>
        </main>

        {selectedEndpoint && spec && <DetailPanel endpoint={selectedEndpoint} spec={spec} onClose={() => setSelectedEndpoint(null)} />}

        <aside className={`activity-panel ${mobileMenuOpen ? 'activity-open' : ''}`}>
          <div className="activity-header"><div><Activity size={15} /><strong>Pipeline activity</strong></div><span className={`pipeline-status ${stage === 'ready' ? 'status-ready' : stage === 'error' ? 'status-error' : ''}`}><span />{stage === 'ready' ? 'READY' : stage === 'error' ? 'ERROR' : ['validating', 'extracting', 'chunking', 'indexing'].includes(stage) ? 'RUNNING' : 'IDLE'}</span></div>
          <section className="pipeline-card"><div className="pipeline-card-heading"><div><span className="pipeline-icon"><Zap size={14} /></span><span><strong>Full pipeline</strong><small>Spec to searchable endpoints</small></span></div><button className={`run-button ${ready ? 'rerun-button' : ''}`} disabled={!spec && !ready} onClick={() => { if (spec) void runPipeline(JSON.stringify(spec.raw), 'current-spec.json'); }}>{['validating', 'extracting', 'chunking', 'indexing'].includes(stage) ? <LoaderCircle size={13} className="spin" /> : ready ? <><ArrowUpRight size={13} /> Re-run</> : <><Zap size={12} /> Run</>}</button></div>
            <div className="pipeline-progress"><span style={{ width: `${progress}%` }} /></div>
            <div className="pipeline-stages">{[['validate', 'validating'], ['extract', 'extracting'], ['chunk', 'chunking'], ['index', 'indexing']].map(([label, key], index) => { const stageIndex = ['validating', 'extracting', 'chunking', 'indexing'].indexOf(stage); const completed = ready || stageIndex > index; const active = stage === key; return <div key={key} className={`pipeline-stage ${completed ? 'stage-complete' : ''} ${active ? 'stage-active' : ''}`}><span>{completed ? <Check size={10} /> : index + 1}</span>{label}</div>; })}</div>
          </section>
          <div className="activity-feed-heading"><span>ACTIVITY LOG</span><span>{logs.length ? `${logs.length} EVENTS` : 'LIVE'}</span></div>
          <div className="activity-feed">{logs.length ? logs.map((log, index) => <div className={`log-entry log-${log.kind}`} key={`${log.time}-${index}`}><span className="log-dot">{log.kind === 'error' ? <X size={10} /> : log.kind === 'success' ? <Check size={10} /> : <Clock3 size={10} />}</span><span className="log-text">{log.message}<small>{log.time}</small></span></div>) : <div className="log-empty"><span className="log-empty-icon"><Activity size={17} /></span><strong>Nothing to report yet</strong><span>Pipeline events will show up here.</span></div>}</div>
          <div className="pipeline-footnote"><Fingerprint size={13} /><span>Processing happens entirely in your browser.</span></div>
        </aside>
      </div>
      <input ref={fileInput} className="file-input" type="file" accept=".json,.yaml,.yml,application/json,text/yaml" onChange={(event) => { void handleFile(event.target.files?.[0]); event.currentTarget.value = ''; }} />
      {stage === 'error' && <div className="toast-error" role="alert"><X size={15} />{logs[0]?.message ?? 'Pipeline failed'}<button aria-label="Dismiss error" onClick={() => setStage(spec ? 'ready' : 'idle')}><X size={14} /></button></div>}
    </div>
  );
}

export default App;
