import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { URI } from 'monaco-editor/esm/vs/base/common/uri.js'
import { JSONWorker } from 'monaco-editor/esm/vs/language/json/jsonWorker.js'
import { blockedSchemaError, restrictJsonSchemaHosts } from './json-schema-host-boundary'

const REMOTE = 'vscode-remote://0123456789abcdef'
const SHARED = 'https://schemas.example.com'
const CROSS_HOST = 'A JSON schema must be on the same host as the file that uses it'
const LITERAL =
  'A JSON schema reference cannot point into an enum, const, default, or examples value'
const files: Record<string, string> = {
  'file:///local/schema.json': '{"properties":{"name":{"type":"string"}}}',
  'file:///local/config.json': '{"$schema":"file:///local/schema.json","name":1}',
  [`${REMOTE}/repo/config.json`]: '{"$schema":"file:///local/schema.json","name":1}',
  [`${REMOTE}/repo/linked.json`]: '{"$schema":"./schema.json","name":1}',
  [`${REMOTE}/repo/schema.json`]: '{"$ref":"file:///local/schema.json"}',
  'file:///local/literals.json': `{"$schema":"${SHARED}/literals.json","value":{"$ref":"file:///local/schema.json"}}`,
  [`${SHARED}/literals.json`]: JSON.stringify({
    properties: {
      value: {
        enum: [{ $ref: 'file:///local/schema.json' }],
        const: { $ref: 'file:///local/schema.json' },
        default: { $ref: 'file:///local/schema.json' },
        examples: [{ $ref: 'file:///local/schema.json' }]
      }
    }
  }),
  'file:///local/pointer.json': `{"$schema":"${SHARED}/pointer.json","name":1}`,
  [`${SHARED}/pointer.json`]: '{"$ref":"#/default","default":{"$ref":"file:///local/schema.json"}}',
  'file:///local/named.json': `{"$schema":"${SHARED}/named.json","name":1}`,
  [`${SHARED}/named.json`]:
    '{"properties":{"default":{"type":"string"},"name":{"$ref":"#/properties/default"}}}'
}
// Mirrors the worker's fetch: blocked ids fail before they reach the renderer.
const fetchSchema = vi.fn(async (url: string) => {
  const blocked = blockedSchemaError(url)
  if (blocked) {
    throw new Error(blocked)
  }
  if (!(url in files)) {
    throw new Error('not found')
  }
  return new Response(files[url])
})

function createWorker(): JSONWorker {
  const models = Object.entries(files).map(([uri, text]) => ({
    uri: URI.parse(uri),
    version: 1,
    getValue: () => text
  }))
  return new JSONWorker(
    { getMirrorModels: () => models },
    {
      languageId: 'json',
      enableSchemaRequest: true,
      languageSettings: { validate: true, schemas: [], schemaValidation: 'error' }
    }
  )
}

async function messages(worker: JSONWorker, uri: string): Promise<string[]> {
  return (await worker.doValidation(uri)).map((diagnostic) => diagnostic.message)
}

function typeErrors(found: string[]): number {
  return found.filter((message) => message.startsWith('Incorrect type')).length
}

beforeAll(() => restrictJsonSchemaHosts())
afterEach(() => {
  fetchSchema.mockClear()
  vi.unstubAllGlobals()
})

describe('JSON schema host boundary', () => {
  it('keeps a cached local schema away from a remote file that names it', async () => {
    vi.stubGlobal('fetch', fetchSchema)
    const worker = createWorker()
    expect(typeErrors(await messages(worker, 'file:///local/config.json'))).toBe(1)
    const remote = await messages(worker, `${REMOTE}/repo/config.json`)
    expect(typeErrors(remote)).toBe(0)
    expect(remote.some((message) => message.includes(CROSS_HOST))).toBe(true)
  })

  it('does not follow a remote schema $ref to a local file', async () => {
    vi.stubGlobal('fetch', fetchSchema)
    const found = await messages(createWorker(), `${REMOTE}/repo/linked.json`)
    expect(typeErrors(found)).toBe(0)
    expect(found.some((message) => message.includes(CROSS_HOST))).toBe(true)
    // The blocked marker must stay absolute, so Monaco never resolves it below the remote schema.
    expect(fetchSchema.mock.calls.map(([url]) => url)).toEqual([
      `${REMOTE}/repo/schema.json`,
      `orca-blocked-schema://cross-host/file:///local/schema.json`
    ])
  })

  it('keeps enum, const, default, and examples values unchanged', async () => {
    vi.stubGlobal('fetch', fetchSchema)
    expect(await messages(createWorker(), 'file:///local/literals.json')).toEqual([])
    expect(fetchSchema.mock.calls.map(([url]) => url)).toEqual([`${SHARED}/literals.json`])
  })

  it('does not use a literal value as a schema through a JSON pointer', async () => {
    vi.stubGlobal('fetch', fetchSchema)
    const found = await messages(createWorker(), 'file:///local/pointer.json')
    expect(typeErrors(found)).toBe(0)
    expect(found.some((message) => message.includes(LITERAL))).toBe(true)
    expect(fetchSchema).not.toHaveBeenCalledWith('file:///local/schema.json')
  })

  it('still follows a pointer to a property that has a keyword name', async () => {
    vi.stubGlobal('fetch', fetchSchema)
    expect(typeErrors(await messages(createWorker(), 'file:///local/named.json'))).toBe(1)
  })
})
