import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { URI } from 'monaco-editor/esm/vs/base/common/uri.js'
import { JSONWorker } from 'monaco-editor/esm/vs/language/json/jsonWorker.js'
import { restrictJsonSchemaHosts } from './json-schema-host-boundary'

const REMOTE = 'vscode-remote://0123456789abcdef'
const files: Record<string, string> = {
  'file:///local/schema.json': '{"properties":{"name":{"type":"string"}}}',
  'file:///local/config.json': '{"$schema":"file:///local/schema.json","name":1}',
  [`${REMOTE}/repo/config.json`]: '{"$schema":"file:///local/schema.json","name":1}',
  [`${REMOTE}/repo/linked.json`]: '{"$schema":"./schema.json","name":1}',
  [`${REMOTE}/repo/schema.json`]: '{"$ref":"file:///local/schema.json"}'
}
const fetchSchema = vi.fn(async (url: string) => {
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

async function typeErrors(worker: JSONWorker, uri: string): Promise<number> {
  const diagnostics = await worker.doValidation(uri)
  return diagnostics.filter((diagnostic) => diagnostic.message.startsWith('Incorrect type')).length
}

beforeAll(() => restrictJsonSchemaHosts())
afterEach(() => vi.unstubAllGlobals())

describe('JSON schema host boundary', () => {
  it('keeps a cached local schema away from a remote file that names it', async () => {
    vi.stubGlobal('fetch', fetchSchema)
    const worker = createWorker()
    expect(await typeErrors(worker, 'file:///local/config.json')).toBe(1)
    expect(await typeErrors(worker, `${REMOTE}/repo/config.json`)).toBe(0)
  })

  it('does not follow a remote schema $ref to a local file', async () => {
    fetchSchema.mockClear()
    vi.stubGlobal('fetch', fetchSchema)
    expect(await typeErrors(createWorker(), `${REMOTE}/repo/linked.json`)).toBe(0)
    expect(fetchSchema).toHaveBeenCalledWith(`${REMOTE}/repo/schema.json`)
    expect(fetchSchema).not.toHaveBeenCalledWith('file:///local/schema.json')
  })
})
