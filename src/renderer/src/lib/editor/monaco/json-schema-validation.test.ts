import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { URI } from 'monaco-editor/esm/vs/base/common/uri.js'
import { toEditorModelUri } from '@/components/editor/model-lifetime/identity/editor-model-uri'
import {
  createJsonSchemaCache,
  fetchJsonSchema,
  MAX_JSON_SCHEMA_BYTES,
  normalizeSafeRemoteSchemaUrl
} from './json-schema-cache'
import {
  matchCatalogSchemaUrl,
  matchesSchemaStorePattern,
  parseJsonSchemaCatalog,
  toJsonSchemaFileMatch
} from './json-schema-catalog'
import { blockedSchemaError, restrictJsonSchemaHosts } from './json-schema-host-boundary'
import { JsoncAwareJSONWorker } from './jsonc-aware-json-worker-class'
import { readJsonSchemaFile } from './json-schema-file-reader'

const mocks = vi.hoisted(() => ({
  getState: vi.fn(),
  context: vi.fn(),
  read: vi.fn(),
  owner: vi.fn()
}))

vi.mock('@/store', () => ({ useAppStore: { getState: mocks.getState } }))
vi.mock('@/lib/editor/file-operations/editor-file-operation-owner', () => ({
  getEditorFileOperationContext: mocks.context
}))
vi.mock('@/runtime/files/reads/runtime-file-read-client', () => ({
  readWorktreeFileContent: mocks.read
}))
vi.mock('@/components/editor/model-lifetime/identity/editor-model-owner', () => ({
  getEditorModelOwnerKey: mocks.owner
}))

const REMOTE = 'vscode-remote://0123456789abcdef'
const SHARED = 'https://schemas.example.com'
const CROSS_HOST = 'A JSON schema must be on the same host as the file that uses it'
const LITERAL =
  'A JSON schema reference cannot point into an enum, const, default, or examples value'
const CONTAINER = 'A JSON schema reference must point to a schema, not to a map of named schemas'
const PROTOTYPE = 'A JSON schema reference cannot traverse prototype properties'

const fixtureFiles: Record<string, string> = {
  'file:///local/schema.json': '{"properties":{"name":{"type":"string"}}}',
  'file:///local/config.json': '{"$schema":"file:///local/schema.json","name":1}',
  'file:///local/tsconfig.json':
    '{\n  // JSONC comment stays allowed\n  "$schema": "./schema.json",\n  "name": 1\n}\n',
  'file:///c%3A/repo/package.json': '{"name":1}',
  'file:///Users/me/My%20Project/package.json': '{"name":1}',
  'file:///repo/a*b/package.json': '{"name":1}',
  'file:///repo/%7Bapp%7D/package.json': '{"name":1}',
  'file:///repo/%5Bslug%5D/package.json': '{"name":1}',
  'diff:original:local:file~3A~2F~2F~2Frepo~2Ftsconfig.json:original:abc':
    '{\n  // diff JSONC comment\n  "$schema": "./missing.schema.json",\n  "a": 1,\n}\n',
  'diff-section:wt:src%2Ftsconfig.node.json:0:original':
    '{\n  // combined diff JSONC comment\n  "a": 1,\n}\n',
  [`${REMOTE}/repo/config.json`]: '{"$schema":"file:///local/schema.json","name":1}',
  [`${REMOTE}/repo/upper.json`]: '{"$schema":"FILE:///local/schema.json","name":1}',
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
    '{"properties":{"default":{"type":"string"},"name":{"$ref":"#/properties/default"}}}',
  'file:///local/map-ref.json': `{"$schema":"${SHARED}/map-ref.json","name":1}`,
  [`${SHARED}/map-ref.json`]:
    '{"$ref":"#/properties","properties":{"$ref":"file:///local/schema.json"}}',
  'file:///local/map-literal.json': `{"$schema":"${SHARED}/map-literal.json","name":1}`,
  [`${SHARED}/map-literal.json`]:
    '{"$ref":"#/properties","properties":{"properties":{"default":{"$ref":"file:///local/schema.json"}}}}',
  'file:///local/nested-map.json': `{"$schema":"${SHARED}/nested-map.json","name":1}`,
  [`${SHARED}/nested-map.json`]:
    '{"$ref":"#/$defs/a/patternProperties","$defs":{"a":{"patternProperties":{"$ref":"file:///local/schema.json"}}}}',
  // Prototype injection bypass attempts via jsonc-parser's `__proto__` assignment.
  'file:///local/proto-root.json': `{"$schema":"${SHARED}/proto-root.json","name":1}`,
  [`${SHARED}/proto-root.json`]: '{"__proto__":{"allOf":[{"$ref":"file:///local/schema.json"}]}}',
  'file:///local/proto-map.json': `{"$schema":"${SHARED}/proto-map.json","name":1}`,
  [`${SHARED}/proto-map.json`]:
    '{"properties":{"__proto__":{"name":{"$ref":"file:///local/schema.json"}}}}',
  'file:///local/proto-ptr.json': `{"$schema":"${SHARED}/proto-ptr.json","name":1}`,
  [`${SHARED}/proto-ptr.json`]:
    '{"$ref":"#/__proto__","__proto__":{"$ref":"file:///local/schema.json"}}',
  [`${SHARED}/pkg.json`]: '{"properties":{"name":{"type":"string"}}}'
}

const fetchSchemaMock = vi.fn(async (url: string) => {
  const blocked = blockedSchemaError(url)
  if (blocked) {
    throw new Error(blocked)
  }
  if (!(url in fixtureFiles)) {
    throw new Error('not found')
  }
  return new Response(fixtureFiles[url])
})

function createJsoncWorker(
  schemas: { uri: string; fileMatch?: string[] }[] = []
): JsoncAwareJSONWorker {
  const models = Object.entries(fixtureFiles).map(([uri, text]) => ({
    uri: URI.parse(uri),
    version: 1,
    getValue: () => text
  }))
  return new JsoncAwareJSONWorker(
    { getMirrorModels: () => models },
    {
      languageId: 'json',
      enableSchemaRequest: true,
      languageSettings: {
        validate: true,
        comments: 'error',
        trailingCommas: 'error',
        schemas,
        schemaValidation: 'error'
      }
    }
  )
}

async function diagnosticMessages(worker: JsoncAwareJSONWorker, uri: string): Promise<string[]> {
  return (await worker.doValidation(uri)).map((d) => d.message ?? '')
}

function countTypeErrors(messages: string[]): number {
  return messages.filter((m) => m.startsWith('Incorrect type')).length
}

beforeAll(() => {
  restrictJsonSchemaHosts()
  restrictJsonSchemaHosts()
})

afterEach(() => {
  fetchSchemaMock.mockClear()
  vi.unstubAllGlobals()
})

describe('JSON schema host boundary, prototype safety & JSONC/diff validation', () => {
  it('enforces cross-host isolation, blocks __proto__/uppercase/pointer escapes, and supports JSONC + Windows/space SchemaStore URIs', async () => {
    vi.stubGlobal('fetch', fetchSchemaMock)
    const worker = createJsoncWorker([
      {
        uri: `${SHARED}/pkg.json`,
        fileMatch: [
          toJsonSchemaFileMatch(URI.parse('file:///c%3A/repo/package.json')),
          toJsonSchemaFileMatch(URI.parse('file:///Users/me/My%20Project/package.json')),
          toJsonSchemaFileMatch(URI.parse('file:///repo/a*b/package.json')),
          toJsonSchemaFileMatch(URI.parse('file:///repo/%7Bapp%7D/package.json')),
          toJsonSchemaFileMatch(URI.parse('file:///repo/%5Bslug%5D/package.json'))
        ]
      }
    ])

    // Windows drive (`c%3A`), spaces (`My%20Project`), and glob-metacharacter folders (`a*b`, `{app}`, `[slug]`) match cleanly!
    for (const specialUri of [
      'file:///c%3A/repo/package.json',
      'file:///Users/me/My%20Project/package.json',
      'file:///repo/a*b/package.json',
      'file:///repo/%7Bapp%7D/package.json',
      'file:///repo/%5Bslug%5D/package.json'
    ]) {
      expect(
        countTypeErrors(await diagnosticMessages(worker, URI.parse(specialUri).toString()))
      ).toBe(1)
    }

    // JSONC tsconfig.json allows comments while enforcing its relative $schema; serialized diff URIs also recognize JSONC and warn (severity 2) on trailing commas.
    const tsconfigMsgs = await diagnosticMessages(worker, 'file:///local/tsconfig.json')
    expect(countTypeErrors(tsconfigMsgs)).toBe(1)
    expect(tsconfigMsgs.some((m) => m.includes('Comments are not permitted'))).toBe(false)

    const diffUri = URI.parse(
      'diff:original:local:file~3A~2F~2F~2Frepo~2Ftsconfig.json:original:abc'
    ).toString()
    const diffDiags = await worker.doValidation(diffUri)
    expect(diffDiags.map((d) => [d.code, d.severity])).toEqual([[519, 2]])

    const combinedDiffUri = URI.parse(
      'diff-section:wt:src%2Ftsconfig.node.json:0:original'
    ).toString()
    const combinedDiffDiags = await worker.doValidation(combinedDiffUri)
    expect(combinedDiffDiags.map((d) => [d.code, d.severity])).toEqual([[519, 2]])

    // Cross-host file:// and uppercase FILE:// from remote host are blocked.
    for (const remoteUri of [`${REMOTE}/repo/config.json`, `${REMOTE}/repo/upper.json`]) {
      const remoteMsgs = await diagnosticMessages(worker, remoteUri)
      expect(countTypeErrors(remoteMsgs)).toBe(0)
      expect(remoteMsgs.some((m) => m.includes(CROSS_HOST))).toBe(true)
    }

    // Prototype lookup in blockedSchemaError never returns Object.prototype methods.
    expect(blockedSchemaError('orca-blocked-schema://toString/x')).toBe(CROSS_HOST)

    // Remote schema $ref to file:// is blocked before reaching renderer.
    fetchSchemaMock.mockClear()
    const linkedMsgs = await diagnosticMessages(createJsoncWorker(), `${REMOTE}/repo/linked.json`)
    expect(countTypeErrors(linkedMsgs)).toBe(0)
    expect(linkedMsgs.some((m) => m.includes(CROSS_HOST))).toBe(true)
    expect(fetchSchemaMock.mock.calls.map(([url]) => url)).toEqual([
      `${REMOTE}/repo/schema.json`,
      'orca-blocked-schema://cross-host/file:///local/schema.json'
    ])

    // `__proto__` injection (root, properties map, and `#/__proto__` pointer) cannot reach `file:///local/schema.json`!
    fetchSchemaMock.mockClear()
    for (const protoFile of ['proto-root', 'proto-map', 'proto-ptr']) {
      const msgs = await diagnosticMessages(createJsoncWorker(), `file:///local/${protoFile}.json`)
      expect(countTypeErrors(msgs)).toBe(0)
      if (protoFile === 'proto-ptr') {
        expect(msgs.some((m) => m.includes(PROTOTYPE))).toBe(true)
      }
    }
    expect(fetchSchemaMock).not.toHaveBeenCalledWith('file:///local/schema.json')

    // Literal data stays unchanged; literal & container pointer escapes are blocked; keyword-named property pointer works.
    fetchSchemaMock.mockClear()
    expect(await diagnosticMessages(createJsoncWorker(), 'file:///local/literals.json')).toEqual([])
    const pointerMsgs = await diagnosticMessages(createJsoncWorker(), 'file:///local/pointer.json')
    expect(pointerMsgs.some((m) => m.includes(LITERAL))).toBe(true)
    for (const name of ['map-ref', 'map-literal', 'nested-map']) {
      const found = await diagnosticMessages(createJsoncWorker(), `file:///local/${name}.json`)
      expect(found.some((m) => m.includes(CONTAINER))).toBe(true)
    }
    expect(fetchSchemaMock).not.toHaveBeenCalledWith('file:///local/schema.json')
    expect(
      countTypeErrors(await diagnosticMessages(createJsoncWorker(), 'file:///local/named.json'))
    ).toBe(1)
  })
})

describe('JSON schema cache, SSRF guard, and fetch policy', () => {
  it('blocks cleartext HTTP, loopback/private/metadata IPs, and credentials while upgrading known registries', () => {
    expect(normalizeSafeRemoteSchemaUrl('http://json.schemastore.org/package.json')).toBe(
      'https://json.schemastore.org/package.json'
    )
    for (const unsafe of [
      'http://evil.com/schema.json',
      'https://localhost/schema.json',
      'https://sub.localhost/schema.json',
      'https://127.0.0.1/schema.json',
      'https://169.254.169.254/latest/meta-data/',
      'https://10.0.0.1/schema.json',
      'https://172.16.0.5/schema.json',
      'https://192.168.1.1/schema.json',
      'https://[::1]/schema.json',
      'https://0x7f000001/schema.json',
      'https://user:pass@example.com/schema.json'
    ]) {
      expect(() => normalizeSafeRemoteSchemaUrl(unsafe)).toThrow()
    }
  })

  it('bypasses cache for workspace schemas, gates remote schemas on setting, bounds LRU/TTL, and aborts oversized streams', async () => {
    let enabled = true
    const load = vi
      .fn()
      .mockResolvedValueOnce('{"title":"v1"}')
      .mockResolvedValueOnce('{"title":"v2"}')
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce('not json')
      .mockResolvedValue('{}')
    const cache = createJsonSchemaCache(load, () => enabled)

    expect(await cache.read(`${REMOTE}/repo/schema.json`)).toContain('v1')
    expect(await cache.read(`${REMOTE}/repo/schema.json`)).toContain('v2')

    await expect(cache.read('https://example.com/a')).rejects.toThrow('offline')
    await expect(cache.read('https://example.com/a')).rejects.toThrow()
    await expect(
      Promise.all([cache.read('https://example.com/a'), cache.read('https://example.com/a')])
    ).resolves.toEqual(['{}', '{}'])
    expect(load).toHaveBeenCalledTimes(5)

    enabled = false
    await expect(cache.read('https://example.com/a')).rejects.toThrow('disabled')
    await expect(cache.read(`${REMOTE}/repo/schema.json`)).resolves.toBe('{}')

    enabled = true
    const hanging = createJsonSchemaCache(
      () => new Promise<string>(() => {}),
      () => true
    )
    const inflight = hanging.read('https://example.com/slow')
    hanging.clear()
    await expect(inflight).rejects.toThrow('cancelled')

    const now = vi.spyOn(Date, 'now').mockReturnValue(1)
    const lruLoad = vi.fn().mockResolvedValue('{}')
    const lru = createJsonSchemaCache(lruLoad, () => true)
    for (let i = 0; i < 33; i += 1) {
      await lru.read(`https://example.com/${i}`)
    }
    await lru.read('https://example.com/0')
    expect(lruLoad).toHaveBeenCalledTimes(34)
    now.mockReturnValue(700_000)
    await lru.read('https://example.com/0')
    expect(lruLoad).toHaveBeenCalledTimes(35)
    now.mockRestore()

    const deniedFetch = vi.fn().mockResolvedValue(new Response('denied', { status: 403 }))
    vi.stubGlobal('fetch', deniedFetch)
    const signal = AbortSignal.timeout(1_000)
    await expect(fetchJsonSchema('https://example.com/s', signal)).rejects.toThrow('403')
    expect(deniedFetch).toHaveBeenCalledWith('https://example.com/s', {
      signal,
      credentials: 'omit',
      referrerPolicy: 'no-referrer'
    })

    const cancel = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new Uint8Array(MAX_JSON_SCHEMA_BYTES + 1))
            },
            cancel
          })
        )
      )
    )
    await expect(
      fetchJsonSchema('https://example.com/big', AbortSignal.timeout(1_000))
    ).rejects.toThrow('2 MB')
    expect(cancel).toHaveBeenCalledOnce()
  })
})

describe('Workspace JSON schema file reader', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.owner.mockReturnValue('remote-a')
    mocks.getState.mockReturnValue({
      openFiles: [
        {
          id: 'config',
          worktreeId: 'remote/repo',
          filePath: '/repo/config.json',
          relativePath: 'config.json'
        }
      ]
    })
    mocks.context.mockReturnValue({
      target: { kind: 'environment', environmentId: 'remote-a' },
      worktreePath: '/repo'
    })
    mocks.read.mockResolvedValue({ isBinary: false, content: '{"type":"object"}' })
  })

  it.each([
    ['C:\\repo\\config.json', 'C:\\repo\\schema.json', 'c:/repo/schema.json'],
    ['C:\\config.json', 'C:\\schema.json', 'c:/schema.json'],
    ['/config.json', '/schema.json', '/schema.json'],
    ['/repo/sub///config.json', '/repo/schema.json', '/repo/schema.json'],
    [
      '\\\\server\\share\\repo\\config.json',
      '\\\\server\\share\\repo\\schema.json',
      '//server/share/repo/schema.json'
    ]
  ])(
    'preserves host paths across OS & drive-root boundaries: %s',
    async (config, schema, expected) => {
      mocks.getState.mockReturnValue({
        openFiles: [
          {
            id: 'config',
            worktreeId: 'remote/repo',
            filePath: config,
            relativePath: config.includes('sub') ? 'sub/config.json' : 'config.json'
          }
        ]
      })
      await expect(readJsonSchemaFile(toEditorModelUri(schema, 'remote-a'))).resolves.toContain(
        'object'
      )
      expect(mocks.read).toHaveBeenCalledWith(mocks.context.mock.results[0].value, expected)
    }
  )

  it('enforces authority isolation, traversal checks, UNC spoofing blocks, and local+remote coexistence', async () => {
    await expect(
      readJsonSchemaFile(toEditorModelUri('/repo/schema.json', 'remote-b'))
    ).rejects.toThrow('owning open workspace')
    await expect(readJsonSchemaFile('file:///repo/schema.json')).rejects.toThrow(
      'relative workspace'
    )

    const remoteModel = URI.parse(toEditorModelUri('/repo/config.json', 'remote-a'))
    await expect(
      readJsonSchemaFile(remoteModel.with({ path: '/repo/../secrets/schema.json' }).toString())
    ).rejects.toThrow('outside')
    await expect(readJsonSchemaFile('file://attacker.com/share/schema.json')).rejects.toThrow(
      'outside'
    )
    await expect(readJsonSchemaFile('data:application/json,{}')).rejects.toThrow('Unsupported')
    expect(mocks.read).not.toHaveBeenCalled()

    mocks.owner.mockImplementation((file: { id: string }) =>
      file.id === 'remote' ? 'remote-a' : ''
    )
    mocks.getState.mockReturnValue({
      openFiles: [
        {
          id: 'remote',
          worktreeId: 'remote/repo',
          filePath: '/repo/a.json',
          relativePath: 'a.json'
        },
        { id: 'local', worktreeId: 'local/repo', filePath: '/repo/b.json', relativePath: 'b.json' }
      ]
    })
    await expect(readJsonSchemaFile('file:///repo/schema.json')).resolves.toContain('object')

    mocks.read.mockResolvedValue({ isBinary: true, content: '' })
    await expect(readJsonSchemaFile('file:///repo/schema.json')).rejects.toThrow('not a text file')
  })
})

describe('SchemaStore catalog admission, specificity ranking & pattern matching', () => {
  it('validates entries, ranks exact/path-scoped matches above wildcards, and honors ! exclusions', () => {
    for (const bad of ['null', '{}', '{"schemas":{}}', 'invalid']) {
      expect(() => parseJsonSchemaCatalog(bad)).toThrow()
    }
    const catalog = parseJsonSchemaCatalog(
      JSON.stringify({
        schemas: [
          null,
          {},
          { url: 'file:///repo/secrets.json', fileMatch: ['package.json'] },
          {
            url: 'https://example.com/generic-config',
            fileMatch: ['*.config.json', '!foo.config.json']
          },
          { url: 'https://example.com/exact-config', fileMatch: ['foo.config.json'] },
          { url: 'https://example.com/generic-settings', fileMatch: ['settings.json'] },
          { url: 'https://example.com/vscode-settings', fileMatch: ['/.vscode/settings.json'] },
          {
            url: 'https://example.com/devcontainer',
            fileMatch: ['.devcontainer/*/devcontainer.json']
          }
        ]
      })
    )

    expect(matchCatalogSchemaUrl(catalog, '/repo/foo.config.json')).toBe(
      'https://example.com/exact-config'
    )
    expect(matchCatalogSchemaUrl(catalog, '/repo/bar.config.json')).toBe(
      'https://example.com/generic-config'
    )
    expect(matchCatalogSchemaUrl(catalog, '/repo/.vscode/settings.json')).toBe(
      'https://example.com/vscode-settings'
    )
    expect(matchCatalogSchemaUrl(catalog, '/repo/.devcontainer/node/devcontainer.json')).toBe(
      'https://example.com/devcontainer'
    )
    expect(matchesSchemaStorePattern('/repo/package.json', ' !package.json')).toBe(false)
    expect(matchesSchemaStorePattern('/repo/a.json', '[a-z].json')).toBe(false)
  })
})
