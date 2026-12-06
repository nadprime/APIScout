# APIScout

APIScout is a local-first API discovery app. Load an OpenAPI 3.x or Swagger 2.0 JSON/YAML file, build its endpoint indexes, then search in plain language. Specifications are processed in your browser and are not uploaded to a backend.

## Requirements

- Node.js 20 LTS or newer
- npm (included with Node.js)

Check that both are installed:

```powershell
node --version
npm --version
```

## Run on Windows

Open PowerShell in the project directory (the directory containing `package.json`), then run:

```powershell
npm ci
npm run dev
```

Open the **Local** URL printed by Vite, usually `http://localhost:5173`.
Keep that terminal open while using the app. Press `Ctrl+C` in the terminal to stop it.

No `.env` file or environment variables are required. The 5 MB upload limit is configured directly in the app.

## Use APIScout

1. Choose an OpenAPI/Swagger `.json`, `.yaml`, or `.yml` file, or drop it onto the upload area. **Try a sample spec** loads a built-in example without needing a file.
2. Wait for validation, endpoint extraction, reference-aware chunking, and indexing to finish. Progress and errors appear in the Pipeline activity panel.
3. Enter a question such as “create a customer order” and select **Search endpoints**. Results combine BM25 keyword ranking with a lightweight local vector similarity index using Reciprocal Rank Fusion (RRF).
4. Select an endpoint to inspect its parameters, request and response schemas, authentication, and source references.

The semantic index is a small, deterministic, browser-local word/character n-gram similarity index. It does not call an LLM, download a model, or require an API key.

## Build and preview

```powershell
npm run build
npm run preview
```

The production files are written to `dist`. Preview prints a local URL; open it in a browser to test the production build.

## Deploy to Cloudflare Pages

1. Push the project to a GitHub repository and import it in Cloudflare Pages.
2. Set the build command to `npm run build` and the build output directory to `dist`.
3. Deploy. No environment variables, backend, functions, or separate API service are required.

## Project files

- `src/App.tsx` — application UI and pipeline flow
- `src/lib/openapi.ts` — JSON/YAML validation, endpoint extraction, and local `$ref` resolution
- `src/lib/search.ts` — endpoint chunks, BM25, vector similarity, and RRF
- `package-lock.json` — reproducible npm dependency versions
