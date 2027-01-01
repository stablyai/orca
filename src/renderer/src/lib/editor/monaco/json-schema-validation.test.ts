import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { URI } from 'monaco-editor/esm/vs/base/common/uri.js'
import { toEditorModelUri } from '@/lib/editor/monaco/editor-model-uri'
import {
  createJsonSchemaCache,
  fetchJsonSchema,
  MAX_JSON_SCHEMA_BYTES,
  normalizeSafeRemoteSchemaUrl
} from './json-schema-cache'
import { toJsonSchemaFileMatch } from './json-schema-catalog'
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
vi.mock('@/lib/editor/monaco/editor-model-owner', () => ({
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
    cache.clear()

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
    lru.clear()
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

  it('json_schema_cache_actively_sweeps_expired_entries_without_reads', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(1_000)
      const single = createJsonSchemaCache(vi.fn().mockResolvedValue('{}'), () => true)
      await single.read('https://example.com/only')
      expect(vi.getTimerCount()).toBe(1)
      await vi.advanceTimersByTimeAsync(10 * 60_000)
      expect(vi.getTimerCount()).toBe(0)

      let resolvePending!: (text: string) => void
      let pendingSignal!: AbortSignal
      const load = vi.fn((uri: string, signal: AbortSignal) => {
        if (uri === 'https://example.com/pending') {
          pendingSignal = signal
          return new Promise<string>((resolve) => {
            resolvePending = resolve
          })
        }
        return Promise.resolve(`{"uri":${JSON.stringify(uri)}}`)
      })
      const cache = createJsonSchemaCache(load, () => true)

      await cache.read('https://example.com/a')
      expect(vi.getTimerCount()).toBe(1)

      await vi.advanceTimersByTimeAsync(5 * 60_000)
      await cache.read('https://example.com/b')
      expect(load).toHaveBeenCalledTimes(2)
      expect(vi.getTimerCount()).toBe(1)

      // Start an in-flight read 1s before `a` expires so the sweep runs while it is unsettled.
      await vi.advanceTimersByTimeAsync(5 * 60_000 - 1_000)
      const pending = cache.read('https://example.com/pending')
      expect(load).toHaveBeenCalledTimes(3)

      await vi.advanceTimersByTimeAsync(1_000)
      expect(pendingSignal.aborted).toBe(false)
      // Trailing sweep must already be rescheduled for `b` alongside `pending`'s fetch timeout.
      expect(vi.getTimerCount()).toBe(2)

      resolvePending('{"ok":true}')
      await expect(pending).resolves.toBe('{"ok":true}')
      expect(vi.getTimerCount()).toBe(1)

      // Roll clock back before `a`'s original expiry (601_000) to prove sweep deleted `a` actively.
      vi.setSystemTime(600_000)
      // `b` is still unexpired and served from cache; `a` was swept and reloads.
      expect(await cache.read('https://example.com/b')).toBe('{"uri":"https://example.com/b"}')
      expect(load).toHaveBeenCalledTimes(3)
      expect(await cache.read('https://example.com/a')).toBe('{"uri":"https://example.com/a"}')
      expect(load).toHaveBeenCalledTimes(4)

      cache.clear()
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('json_schema_cache_clamps_sweep_timer_delay_after_large_backward_clock_jump', async () => {
    vi.useFakeTimers()
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout')
    try {
      const thirtyDaysMs = 30 * 24 * 60 * 60_000
      vi.setSystemTime(thirtyDaysMs)
      const cache = createJsonSchemaCache(vi.fn().mockResolvedValue('{}'), () => true)
      await cache.read('https://example.com/future')

      setTimeoutSpy.mockClear()
      // Jump backward past 2^31 - 1 ms (~24.85 days) while the sweep timer is pending.
      vi.setSystemTime(0)
      await vi.advanceTimersByTimeAsync(10 * 60_000)

      expect(setTimeoutSpy).toHaveBeenCalledTimes(1)
      expect(setTimeoutSpy.mock.calls[0]?.[1]).toBe(10 * 60_000)

      await vi.advanceTimersByTimeAsync(10 * 60_000 - 1)
      expect(setTimeoutSpy).toHaveBeenCalledTimes(1)

      cache.clear()
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      setTimeoutSpy.mockRestore()
      vi.useRealTimers()
    }
  })

  it('json_schema_cache_sweep_skips_inflight_entries_even_when_past_expires', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(1_000)
      let resolvePending!: (text: string) => void
      let pendingSignal!: AbortSignal
      const load = vi.fn((uri: string, signal: AbortSignal) => {
        if (uri === 'https://example.com/pending') {
          pendingSignal = signal
          return new Promise<string>((resolve) => {
            resolvePending = resolve
          })
        }
        return Promise.resolve('{"a":true}')
      })
      const cache = createJsonSchemaCache(load, () => true)
      await cache.read('https://example.com/a')

      // Advance to 1ms before `a`'s sweep fires, start `pending`, then jump clock past `pending.expires`.
      await vi.advanceTimersByTimeAsync(10 * 60_000 - 1)
      const pending = cache.read('https://example.com/pending')
      expect(load).toHaveBeenCalledTimes(2)

      vi.setSystemTime(1_201_000)
      await vi.advanceTimersByTimeAsync(1)
      expect(pendingSignal.aborted).toBe(false)

      // Roll clock back before `pending.expires` (1_200_999) so a surviving entry must coalesce.
      vi.setSystemTime(1_200_000)
      const coalesced = cache.read('https://example.com/pending')
      expect(load).toHaveBeenCalledTimes(2)

      resolvePending('{"ok":true}')
      await expect(Promise.all([pending, coalesced])).resolves.toEqual([
        '{"ok":true}',
        '{"ok":true}'
      ])

      cache.clear()
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('json_schema_cache_reschedules_sweep_on_settled_replacement_and_overflow_eviction', async () => {
    vi.useFakeTimers()
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout')
    try {
      // Settled-entry replacement: replacing an expired settled entry cancels its old sweep timer.
      vi.setSystemTime(1_000)
      let resolveReload!: (text: string) => void
      const replaceLoad = vi
        .fn()
        .mockResolvedValueOnce('{"v":1}')
        .mockImplementationOnce(
          () =>
            new Promise<string>((resolve) => {
              resolveReload = resolve
            })
        )
      const replacing = createJsonSchemaCache(replaceLoad, () => true)
      await replacing.read('https://example.com/a')
      expect(vi.getTimerCount()).toBe(1)

      vi.setSystemTime(700_000)
      const reload = replacing.read('https://example.com/a')
      // Only the replacement read's fetch timeout may remain; old sweep timer must be cancelled.
      expect(vi.getTimerCount()).toBe(1)

      resolveReload('{"v":2}')
      await expect(reload).resolves.toBe('{"v":2}')
      replacing.clear()
      expect(vi.getTimerCount()).toBe(0)

      // Overflow eviction: evicting the earliest-expiring entry reschedules sweep to the next entry.
      vi.setSystemTime(1_000)
      let resolveOverflow!: (text: string) => void
      const overflowLoad = vi.fn((uri: string) => {
        if (uri === 'https://example.com/32') {
          return new Promise<string>((resolve) => {
            resolveOverflow = resolve
          })
        }
        return Promise.resolve(`{"uri":${JSON.stringify(uri)}}`)
      })
      const overflow = createJsonSchemaCache(overflowLoad, () => true)
      await overflow.read('https://example.com/0')
      await vi.advanceTimersByTimeAsync(100_000)
      for (let i = 1; i <= 31; i += 1) {
        await overflow.read(`https://example.com/${i}`)
      }

      setTimeoutSpy.mockClear()
      const p32 = overflow.read('https://example.com/32')
      // Before entry 32 settles, evicting entry 0 must already reschedule sweep to t=701_000 (600_000ms away).
      expect(setTimeoutSpy.mock.calls.map((call) => call[1])).toEqual([8_000, 10 * 60_000])

      resolveOverflow('{"uri":"https://example.com/32"}')
      await expect(p32).resolves.toBe('{"uri":"https://example.com/32"}')

      // Advance to t=701_000, roll clock back to t=700_000, and confirm entry 1 was actively swept.
      await vi.advanceTimersByTimeAsync(10 * 60_000)
      vi.setSystemTime(700_000)
      const callsBefore = overflowLoad.mock.calls.length
      await overflow.read('https://example.com/1')
      expect(overflowLoad).toHaveBeenCalledTimes(callsBefore + 1)

      overflow.clear()
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      setTimeoutSpy.mockRestore()
      vi.useRealTimers()
    }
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
