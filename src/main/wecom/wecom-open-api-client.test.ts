import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  computeWeComCliSignature,
  createWeComOpenApiClient,
  listServiceMethods,
  WeComOpenApiError
} from './wecom-open-api-client'
import { listAllServiceMethods } from './wecom-open-api-schema'

type FetchCall = { url: string; headers: Record<string, string>; body: Record<string, unknown> }

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' }
  })
}

function nestedEnvelope(inner: unknown, outerExtra?: Record<string, unknown>) {
  return {
    errcode: 0,
    errmsg: 'ok',
    results_json: JSON.stringify(
      isJsonContainer(inner)
        ? { result: typeof inner === 'string' ? inner : JSON.stringify(inner) }
        : inner
    ),
    ...outerExtra
  }
}

function isJsonContainer(value: unknown): boolean {
  return typeof value !== 'number' && typeof value !== 'boolean'
}

const AUTH_TOKEN = 'tok_abcdefghijklmno1234567890'
const BOT_WID = 'aibWidTest123'
const SECRET = 'secret-test-key'

function baseFetch(handler: (call: FetchCall) => unknown) {
  const calls: FetchCall[] = []
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fetch records RequestInit headers passed by WeComOpenApiClient which are always string-valued
    const headers = (init?.headers ?? {}) as Record<string, string>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: JSON.parse result validated by the test assertions that immediately read it
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
    const call = { url, headers, body }
    calls.push(call)
    const result = await handler(call)
    if (result instanceof Response) {
      return result
    }
    return jsonResponse(result)
  }
  return { calls, fetchImpl }
}

const credProvider = async (botWid: string) => ({ botWid, secret: SECRET })

describe('computeWeComCliSignature', () => {
  it('computes lowercase hex sha256 of secret + botWid + timeSeconds + nonce', () => {
    const timeSeconds = 1_798_564_176
    const nonce = 'cli_1798564176123_a1b2c3d4'
    const expected = createHash('sha256')
      .update(`${SECRET}${BOT_WID}${timeSeconds}${nonce}`, 'utf8')
      .digest('hex')
    expect(computeWeComCliSignature(SECRET, BOT_WID, timeSeconds, nonce)).toBe(expected)
    expect(computeWeComCliSignature('other', BOT_WID, timeSeconds, nonce)).not.toBe(expected)
  })
})

describe('createWeComOpenApiClient auth & envelope', () => {
  it('authenticates with cred.botWid (not Orca bot UUID) and caches token across calls', async () => {
    const { calls, fetchImpl } = baseFetch((call) => {
      if (call.url.includes('get_cli_config')) {
        return { errcode: 0, token: AUTH_TOKEN, expires_in: 7200 }
      }
      return nestedEnvelope({ schedules: [{ id: 's1' }] })
    })
    const client = createWeComOpenApiClient({ getCredential: credProvider, fetchImpl })
    const r1 = await client.call(BOT_WID, '/calendar/schedules/list', { begin_time: '2026-12-30' })
    const r2 = await client.call(BOT_WID, '/calendar/schedules/list', { begin_time: '2026-12-31' })

    expect(r1).toEqual({ schedules: [{ id: 's1' }] })
    expect(r2).toEqual({ schedules: [{ id: 's1' }] })
    const authCalls = calls.filter((c) => c.url.includes('get_cli_config'))
    const firstAuth = authCalls.find((c) => c.url.includes('get_cli_config'))
    expect(authCalls).toHaveLength(1)
    expect(firstAuth?.body.bot_id).toBe(BOT_WID)
    expect(firstAuth?.body.bot_id).not.toBe('5581e826-1111-2222-3333-444455556666')
    expect(firstAuth?.body.bind_source).toBe(1)
    expect(firstAuth?.headers.Authorization).toBeUndefined()
    const biz = calls.filter((c) => c.url.includes('/cli/calendar'))
    const firstBiz = biz.find((c) => c.url.includes('/cli/calendar'))
    expect(firstBiz?.headers.Authorization).toBe(`Bearer ${AUTH_TOKEN}`)
    expect(firstBiz?.body.payload).toBe('{"begin_time":"2026-12-30"}')
  })

  it('deduplicates 5 concurrent auth requests into a single get_cli_config call', async () => {
    let authCount = 0
    const gate = Promise.withResolvers<void>()
    const { fetchImpl } = baseFetch(async (call) => {
      if (call.url.includes('get_cli_config')) {
        authCount += 1
        await gate.promise
        return { errcode: 0, token: AUTH_TOKEN }
      }
      return nestedEnvelope({ ok: true })
    })
    const client = createWeComOpenApiClient({ getCredential: credProvider, fetchImpl })
    const pending = Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        client.call(BOT_WID, `/calendar/schedules/get`, { id: i })
      )
    )
    // Release the single shared auth call once all 5 callers have entered the client.
    queueMicrotask(() => queueMicrotask(() => gate.resolve()))
    const results = await pending
    expect(results).toHaveLength(5)
    expect(authCount).toBe(1)
  })

  it('refreshes token on 853004 once and replays original request; fails after second 853004', async () => {
    let tokensIssued = 0
    let acceptToken = AUTH_TOKEN
    let bizAttempts = 0
    let callsBeforeRefresh = 0
    const { calls, fetchImpl } = baseFetch((call) => {
      if (call.url.includes('get_cli_config')) {
        tokensIssued += 1
        if (tokensIssued > 1) {
          callsBeforeRefresh = bizAttempts
        }
        acceptToken = `tok_v${tokensIssued}_${'x'.repeat(36)}`
        return { errcode: 0, token: acceptToken }
      }
      bizAttempts += 1
      // Simulate a token revoked server-side after issuance: first token is rejected, refreshed token succeeds.
      if (tokensIssued === 1 || call.headers.Authorization !== `Bearer ${acceptToken}`) {
        return { errcode: 853004, errmsg: 'token expired' }
      }
      return nestedEnvelope({ ok: true, attempt: bizAttempts })
    })
    const client = createWeComOpenApiClient({ getCredential: credProvider, fetchImpl })
    const first = await client.call(BOT_WID, '/calendar/schedules/create', { subject: 'demo' })
    expect(first).toEqual({ ok: true, attempt: 2 })
    expect(tokensIssued).toBe(2)
    expect(callsBeforeRefresh).toBe(1)

    // Force 853004 on all business calls now; replay once then surface 853004.
    const failingFetch = baseFetch((call) => {
      if (call.url.includes('get_cli_config')) {
        tokensIssued += 1
        return { errcode: 0, token: `tok_v${tokensIssued}_${'x'.repeat(36)}` }
      }
      return { errcode: 853004, errmsg: 'token expired again' }
    })
    const client2 = createWeComOpenApiClient({
      getCredential: credProvider,
      fetchImpl: failingFetch.fetchImpl
    })
    await expect(client2.call(BOT_WID, '/calendar/schedules/list')).rejects.toMatchObject({
      errcode: 853004
    })
    expect(failingFetch.calls.filter((c) => !c.url.includes('get_cli_config'))).toHaveLength(2)
    expect(calls.some((c) => String(c.body.payload).includes('demo'))).toBe(true)
  })

  it('parses results_json + result double JSON strings and falls back when result is not JSON', async () => {
    let mode: 'json' | 'plain' | 'innerObj' | 'innerErr' = 'json'
    const { fetchImpl } = baseFetch((call) => {
      if (call.url.includes('get_cli_config')) {
        return { errcode: 0, token: AUTH_TOKEN }
      }
      if (mode === 'json') {
        return {
          errcode: 0,
          results_json: JSON.stringify({ result: '{"items":[1,2]}' })
        }
      }
      if (mode === 'plain') {
        return {
          errcode: 0,
          results_json: JSON.stringify({ result: 'plain-text-body-not-json' })
        }
      }
      if (mode === 'innerObj') {
        return { errcode: 0, results_json: JSON.stringify({ plain: 'field' }) }
      }
      return {
        errcode: 0,
        results_json: JSON.stringify({ error: { code: 40001, message: 'bad param' } })
      }
    })
    const client = createWeComOpenApiClient({ getCredential: credProvider, fetchImpl })
    expect(await client.call(BOT_WID, '/calendar/a/b', {})).toEqual({ items: [1, 2] })
    mode = 'plain'
    expect(await client.call(BOT_WID, '/calendar/a/b', {})).toBe('plain-text-body-not-json')
    mode = 'innerObj'
    expect(await client.call(BOT_WID, '/calendar/a/b', {})).toEqual({ plain: 'field' })
    mode = 'innerErr'
    await expect(client.call(BOT_WID, '/calendar/a/b', {})).rejects.toMatchObject({
      errcode: 40001
    })
  })

  it('rejects path traversal, query injection and invalid service names before any HTTP request', async () => {
    const { calls, fetchImpl } = baseFetch(() => ({ errcode: 0, token: AUTH_TOKEN }))
    const client = createWeComOpenApiClient({ getCredential: credProvider, fetchImpl })
    for (const bad of [
      '../evil',
      '/../evil',
      '//evil.com/x',
      '/calendar?service=evil',
      'no-slash',
      '/a b'
    ]) {
      await expect(client.call(BOT_WID, bad, {})).rejects.toBeInstanceOf(WeComOpenApiError)
    }
    for (const badService of ['../evil', 'Calendar?x=1', 'evil/../x', 'a'.repeat(40), '9bad']) {
      await expect(client.discover(BOT_WID, badService)).rejects.toBeInstanceOf(WeComOpenApiError)
    }
    expect(calls).toHaveLength(0)
  })

  it('caches discovery per service for 5 minutes independently of token, supports refresh and query param', async () => {
    let nowMs = 1_000_000
    let discCount = 0
    const { calls, fetchImpl } = baseFetch((call) => {
      if (call.url.includes('get_cli_config')) {
        return { errcode: 0, token: AUTH_TOKEN }
      }
      discCount += 1
      return nestedEnvelope({ name: 'calendar', resources: {} })
    })
    const client = createWeComOpenApiClient({
      getCredential: credProvider,
      fetchImpl,
      now: () => nowMs
    })
    await client.discover(BOT_WID, 'calendar')
    await client.discover(BOT_WID, 'calendar')
    expect(discCount).toBe(1)
    expect(calls.find((c) => c.url.includes('service/discovery'))?.url).toContain(
      'service=calendar'
    )
    nowMs += 5 * 60 * 1000 + 1
    await client.discover(BOT_WID, 'calendar')
    expect(discCount).toBe(2)
    await client.discover(BOT_WID, 'calendar', { refresh: true })
    expect(discCount).toBe(3)
  })

  it('never leaks secret or token in error objects or messages', async () => {
    const { fetchImpl } = baseFetch((call) =>
      call.url.includes('get_cli_config')
        ? { errcode: 0, token: AUTH_TOKEN }
        : { errcode: 853004, errmsg: `token ${AUTH_TOKEN} and secret ${SECRET} invalid` }
    )
    const client = createWeComOpenApiClient({
      getCredential: async (botWid) => ({ botWid, secret: SECRET }),
      fetchImpl
    })
    const outcome = await client.call(BOT_WID, '/calendar/a', {}).then(
      () => null,
      (error: unknown) => error
    )
    expect(outcome).toBeInstanceOf(WeComOpenApiError)
    if (!(outcome instanceof WeComOpenApiError)) {
      throw new Error('expected WeComOpenApiError rejection')
    }
    expect(JSON.stringify(outcome)).not.toContain(SECRET)
    expect(JSON.stringify(outcome)).not.toContain(AUTH_TOKEN)
    expect(String(outcome)).not.toContain(SECRET)
    expect(String(outcome)).not.toContain(AUTH_TOKEN)
  })

  it('passes AbortSignal and enforces request timeout without leaking timers', async () => {
    vi.useFakeTimers()
    try {
      let capturedSignal: AbortSignal | null | undefined
      const abortAwareFetch: typeof fetch = (_input, init) => {
        capturedSignal = init?.signal
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), {
            once: true
          })
        })
      }
      const client = createWeComOpenApiClient({
        getCredential: credProvider,
        fetchImpl: abortAwareFetch,
        timeoutMs: 15_000
      })
      const pending = client.discover(BOT_WID, 'calendar')
      const assertion = expect(pending).rejects.toBeInstanceOf(WeComOpenApiError)
      await vi.advanceTimersByTimeAsync(15_001)
      await assertion
      expect(capturedSignal?.aborted).toBe(true)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('listServiceMethods against real calendar discovery fixture', () => {
  const fixturePath = join(__dirname, '__tests__/fixtures/calendar-discovery.json')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: JSON.parse result validated by the test assertions that immediately read it
  const rawFixture = JSON.parse(readFileSync(fixturePath, 'utf8')) as { result: string }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: JSON.parse result validated by the test assertions that immediately read it
  const schema = JSON.parse(rawFixture.result) as Record<string, unknown>

  it('flattens calendar resources to slash paths, http methods and resolved inputSchema', () => {
    const methods = listServiceMethods(schema)
    const paths = methods.map((m) => m.path)
    expect(paths).toContain('/calendar/schedules/list')
    expect(paths).toContain('/calendar/schedules/create')
    expect(paths).toContain('/calendar/schedules/free/list')

    const list = methods.find((m) => m.path === '/calendar/schedules/list')
    expect(list?.httpMethod).toBe('POST')
    expect(list?.description).toContain('日程')
    expect(list?.description.length).toBeLessThanOrEqual(160)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: discovery fixture schema properties object narrowed to expected per-property schema map
    const props = (list?.inputSchema.properties ?? {}) as Record<string, Record<string, unknown>>
    expect(props.begin_time?.type).toBe('string')
    expect(props.end_time?.type).toBe('string')

    const create = methods.find((m) => m.path === '/calendar/schedules/create')
    expect(create?.inputSchema.required).toEqual(
      expect.arrayContaining(['subject', 'begin_time', 'end_time'])
    )
    expect(JSON.stringify(create?.inputSchema)).not.toContain('"$ref":"ScheduleAttendee"')
    expect(JSON.stringify(create?.inputSchema)).toContain('type')
  })

  it('terminates safely on circular $ref schemas and handles top-level methods', () => {
    const cyclic = {
      methods: {
        ping: {
          path: '/calendar/ping',
          http_method: 'POST',
          request: { $ref: 'Node' },
          description: 'x'
        }
      },
      schemas: { Node: { type: 'object', properties: { child: { $ref: 'Node' } } } }
    }
    const out = listServiceMethods(cyclic)
    expect(out).toHaveLength(1)
    expect(out[0]?.path).toBe('/calendar/ping')
  })

  it('keeps the full callable inventory when presentation exceeds the byte budget, and packs within MAX_SCHEMA_BYTES', () => {
    const methods: Record<string, unknown> = {}
    for (let i = 0; i < 120; i += 1) {
      const properties: Record<string, unknown> = {}
      for (let j = 0; j < 20; j += 1) {
        properties[`field_${j}`] = { type: 'string', description: '说明'.repeat(40) }
      }
      methods[`m${i}`] = {
        path: `/calendar/m${i}/do`,
        http_method: 'POST',
        description: '长描述'.repeat(40),
        request: { type: 'object', properties }
      }
    }
    const schema = { methods }
    const full = listAllServiceMethods(schema)
    expect(full.length).toBe(120)
    const shown = listServiceMethods(schema)
    expect(Buffer.byteLength(JSON.stringify(shown), 'utf8')).toBeLessThanOrEqual(24_000)
    expect(shown.length).toBeLessThan(120)
  })

  it('cancelling one caller during shared auth neither aborts the other waiter nor sets an auth-failure cooldown', async () => {
    let authRequests = 0
    const { fetchImpl } = baseFetch(async (call) => {
      if (call.url.includes('get_cli_config')) {
        authRequests += 1
        await new Promise<void>((resolve) => setTimeout(resolve, 30))
        return { errcode: 0, token: AUTH_TOKEN }
      }
      return { errcode: 0, results_json: JSON.stringify({ result: '{"ok":true}' }) }
    })
    const client = createWeComOpenApiClient({ getCredential: credProvider, fetchImpl })
    const c1 = new AbortController()
    const first = client.call(BOT_WID, '/calendar/a', {}, { signal: c1.signal })
    const second = client.call(BOT_WID, '/calendar/b', {})
    c1.abort()
    await expect(first).rejects.toThrow('aborted')
    await expect(second).resolves.toBeDefined()
    expect(authRequests).toBe(1)
  })

  it('does not let an older discovery response overwrite a newer refresh result', async () => {
    const slowResponse = Promise.withResolvers<Response>()
    let callIdx = 0
    const { fetchImpl } = baseFetch((call) => {
      if (call.url.includes('get_cli_config')) {
        return { errcode: 0, token: AUTH_TOKEN }
      }
      callIdx += 1
      if (callIdx === 1) {
        return slowResponse.promise
      }
      return nestedEnvelope({ version: 'new' })
    })
    const client = createWeComOpenApiClient({ getCredential: credProvider, fetchImpl })
    const slow = client.discover(BOT_WID, 'calendar')
    const fast = client.discover(BOT_WID, 'calendar', { refresh: true })
    await expect(fast).resolves.toEqual({ version: 'new' })
    slowResponse.resolve(jsonResponse(nestedEnvelope({ version: 'old' })))
    await slow
    expect(await client.discover(BOT_WID, 'calendar')).toEqual({ version: 'new' })
  })
})
