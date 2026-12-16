import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { URI } from 'monaco-editor/esm/vs/base/common/uri.js'
import {
  matchCatalogSchemaUrl,
  parseJsonSchemaCatalog,
  toJsonSchemaFileMatch
} from './json-schema-catalog'
import { restrictJsonSchemaHosts } from './json-schema-host-boundary'
import { JsoncAwareJSONWorker } from './jsonc-aware-json-worker-class'

// The SchemaStore catalog entries that claim manifest.json, plus one that alone claims package.json.
const FOXX = 'https://www.schemastore.org/foxx-manifest.json'
const HOME_ASSISTANT =
  'https://raw.githubusercontent.com/home-assistant/core/refs/heads/dev/script/json_schemas/manifest_schema.json'
const NPM = 'https://www.schemastore.org/package.json'
const UI5 = 'https://raw.githubusercontent.com/UI5/manifest/main/schema.json'
const WEB_EXTENSION = 'https://www.schemastore.org/webextension.json'
const WEB_APP_MANIFEST = 'https://www.schemastore.org/web-manifest-combined.json'
const catalog = parseJsonSchemaCatalog(
  JSON.stringify({
    schemas: [
      { url: FOXX, fileMatch: ['manifest.json'] },
      { url: HOME_ASSISTANT, fileMatch: ['**/custom_components/*/manifest.json'] },
      { url: NPM, fileMatch: ['package.json'] },
      { url: UI5, fileMatch: ['**/webapp/manifest.json', '**/src/manifest.json'] },
      { url: WEB_EXTENSION, fileMatch: ['manifest.json'] },
      { url: WEB_APP_MANIFEST, fileMatch: ['manifest.json', '*.webmanifest'] }
    ]
  })
)

// Minimal stand-ins: UI5 requires its SAP sections; a WebExtension manifest_version is an integer.
const schemas: Record<string, string> = {
  [UI5]: JSON.stringify({
    type: 'object',
    required: ['sap.app'],
    additionalProperties: false,
    properties: { 'sap.app': {} }
  }),
  [WEB_EXTENSION]: JSON.stringify({
    type: 'object',
    properties: { manifest_version: { type: 'integer' } }
  })
}

// Chrome extensions often keep the manifest in src/.
const EXTENSION_MANIFEST = 'file:///Users/me/tab-notes/src/manifest.json'
const DECLARED_MANIFEST = 'file:///Users/me/link-saver/src/manifest.json'
const files: Record<string, string> = {
  [EXTENSION_MANIFEST]: '{ "manifest_version": 3, "name": "Tab Notes", "version": "1.2.0" }',
  [DECLARED_MANIFEST]: `{ "$schema": "${WEB_EXTENSION}", "manifest_version": "3" }`
}

/** Configures the JSON worker the way installMonacoJsonSchemas does for these open files. */
async function problems(uri: string): Promise<string[]> {
  const byUrl = new Map<string, string[]>()
  for (const fileUri of Object.keys(files)) {
    const parsed = URI.parse(fileUri)
    const url = matchCatalogSchemaUrl(catalog, parsed.path)
    if (url) {
      byUrl.set(url, [...(byUrl.get(url) ?? []), toJsonSchemaFileMatch(parsed)])
    }
  }
  const models = Object.entries(files).map(([fileUri, text]) => ({
    uri: URI.parse(fileUri),
    version: 1,
    getValue: () => text
  }))
  const worker = new JsoncAwareJSONWorker(
    { getMirrorModels: () => models },
    {
      languageId: 'json',
      enableSchemaRequest: true,
      languageSettings: {
        validate: true,
        schemaValidation: 'error',
        schemas: [...byUrl].map(([url, fileMatch]) => ({ uri: url, fileMatch }))
      }
    }
  )
  const diagnostics = await worker.doValidation(URI.parse(uri).toString())
  return diagnostics.map((diagnostic) => diagnostic.message ?? '')
}

beforeAll(() => {
  restrictJsonSchemaHosts()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('SchemaStore file names that several schemas claim', () => {
  it('applies no catalog schema to manifest.json, in any folder', () => {
    const paths = [
      '/Users/me/tab-notes/src/manifest.json',
      '/Users/me/ha-config/custom_components/garage_door/manifest.json',
      '/Users/me/site/public/manifest.json'
    ]
    // main: SAP UI5 (its **/src/manifest.json is the most specific match), then ArangoDB Foxx.
    expect(paths.map((path) => matchCatalogSchemaUrl(catalog, path))).toEqual([null, null, null])
  })

  it('still applies a schema where only one schema claims the name (control)', () => {
    expect(matchCatalogSchemaUrl(catalog, '/Users/me/tab-notes/package.json')).toBe(NPM)
    expect(matchCatalogSchemaUrl(catalog, '/Users/me/site/public/app.webmanifest')).toBe(
      WEB_APP_MANIFEST
    )
  })

  it('shows no other format errors in an extension manifest, and its own $schema still applies', async () => {
    vi.stubGlobal('fetch', async (url: string) => new Response(schemas[url] ?? '{}'))
    // main: 'Missing property "sap.app".' and 'Property manifest_version is not allowed.' and so on.
    expect(await problems(EXTENSION_MANIFEST)).toEqual([])
    expect(await problems(DECLARED_MANIFEST)).toEqual(['Incorrect type. Expected "integer".'])
  })
})
