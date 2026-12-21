// Region probe hosts (<prefix>.<DIRECTOR_HOSTNAME>): /health makes one call to a fixed object
// created in that region; every other hostname's /health is unchanged and touches no object.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { ALIAS_HOST, DIRECTOR_HOST, DIRECTOR_VARS, EDGE_URL, baseEnv, stubUpgradeGlobals } from './director-fixture'

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    constructor(
      readonly ctx: unknown,
      readonly env: unknown
    ) {}
  }
}))
const { default: worker } = await import('../src/index')
const { REGION_PROBE_TIMEOUT_MS } = await import('../src/region-probe')

const PLAIN = JSON.stringify({ ok: true, connectionCapacityProtocol: 2 })

beforeAll(() => {
  stubUpgradeGlobals()
})
afterEach(() => {
  vi.useRealTimers()
})

function harness(vars: Record<string, string> = DIRECTOR_VARS, healthCheck: () => Promise<{ ok: boolean }> = async () => ({ ok: true }), limited = false) {
  const calls: string[] = []
  const limiterKeys: string[] = []
  const metrics: string[] = []
  const env = {
    ...baseEnv('{"keys":[]}'),
    HOST_RELAY: {
      idFromName: (name: string) => name,
      get: (id: string, options?: { locationHint?: string }) => (
        calls.push(`get ${id} ${options?.locationHint ?? '-'}`),
        { healthCheck: () => (calls.push(`healthCheck ${id}`), healthCheck()) }
      )
    },
    SPLICE_RELAY: { idFromName: (name: string) => name, get: () => ({}) },
    PREAUTH_LIMITER: { limit: async ({ key }: { key: string }) => (limiterKeys.push(key), { success: !limited }) },
    METRICS: { writeDataPoint: ({ blobs }: { blobs: string[] }) => metrics.push(`${blobs[0]}:${blobs[1]}`) },
    ...vars
  }
  const send = async (hostname: string, init: RequestInit = {}, path = '/health') => {
    const response = await worker.fetch(new Request(`https://${hostname}${path}`, { ...init, headers: { 'cf-connecting-ip': '203.0.113.1' } }), env as never)
    return { status: response.status, body: await response.text(), cache: response.headers.get('cache-control') }
  }
  return { send, calls, limiterKeys, metrics }
}

describe('region probe hosts', () => {
  it('measures each region through an object created there', async () => {
    const h = harness()
    expect(await h.send(`us.probe.${DIRECTOR_HOST}`)).toEqual({ status: 200, body: '{"ok":true}', cache: 'no-store' })
    expect(await h.send(`ASIA.probe.${DIRECTOR_HOST}`)).toEqual({ status: 200, body: '{"ok":true}', cache: 'no-store' })
    expect(h.calls).toEqual(['get probe:enam enam', 'healthCheck probe:enam', 'get probe:apac apac', 'healthCheck probe:apac'])
    expect(h.limiterKeys).toEqual(['probe:203.0.113.1', 'probe:203.0.113.1'])
    expect(h.metrics).toEqual(['region_probe:enam:ok', 'region_probe:apac:ok'])
  })

  it('answers 503 when the region object fails, refuses, or is slow', async () => {
    expect((await harness(DIRECTOR_VARS, async () => { throw new Error('down') }).send(`us.probe.${DIRECTOR_HOST}`)).status).toBe(503)
    const refused = harness(DIRECTOR_VARS, async () => ({ ok: false }))
    expect((await refused.send(`us.probe.${DIRECTOR_HOST}`)).status).toBe(503)
    expect(refused.metrics).toEqual(['region_probe:enam:fail'])
    vi.useFakeTimers()
    const slow = harness(DIRECTOR_VARS, () => new Promise(() => {}))
    const pending = slow.send(`asia.probe.${DIRECTOR_HOST}`)
    await vi.advanceTimersByTimeAsync(REGION_PROBE_TIMEOUT_MS)
    expect((await pending).status).toBe(503)
  })

  it('limits per source before any object call, and allows only GET', async () => {
    const limited = harness(DIRECTOR_VARS, async () => ({ ok: true }), true)
    expect((await limited.send(`us.probe.${DIRECTOR_HOST}`)).status).toBe(429)
    expect(limited.calls).toEqual([])
    const h = harness()
    expect((await h.send(`us.probe.${DIRECTOR_HOST}`, { method: 'POST' })).status).toBe(405)
    expect(h.calls).toEqual([])
  })

  it('answers the probe hosts under each director alias too', async () => {
    const h = harness({ ...DIRECTOR_VARS, DIRECTOR_HOSTNAME_ALIASES: ALIAS_HOST })
    expect(await h.send(`us.probe.${ALIAS_HOST}`)).toEqual({ status: 200, body: '{"ok":true}', cache: 'no-store' })
    expect(await h.send(`asia.probe.${ALIAS_HOST}`)).toEqual({ status: 200, body: '{"ok":true}', cache: 'no-store' })
    expect(await h.send(`us.probe.${DIRECTOR_HOST}`)).toEqual({ status: 200, body: '{"ok":true}', cache: 'no-store' })
    expect(h.metrics).toEqual(['region_probe:enam:ok', 'region_probe:apac:ok', 'region_probe:enam:ok'])
    // Without the alias, its probe hosts are plain /health.
    const off = harness()
    expect(await off.send(`us.probe.${ALIAS_HOST}`)).toEqual({ status: 200, body: PLAIN, cache: null })
    expect(off.calls).toEqual([])
  })

  it('leaves /health on every other hostname, and with the director off, unchanged', async () => {
    const h = harness()
    for (const hostname of [DIRECTOR_HOST, new URL(EDGE_URL).hostname, `eu.probe.${DIRECTOR_HOST}`, `us.probe.x.${DIRECTOR_HOST}`, `us.probe.${DIRECTOR_HOST}.evil.example`, `us.probe.${DIRECTOR_HOST}.`]) {
      expect(await h.send(hostname)).toEqual({ status: 200, body: PLAIN, cache: null })
    }
    const off = harness({})
    expect(await off.send(`us.probe.${DIRECTOR_HOST}`)).toEqual({ status: 200, body: PLAIN, cache: null })
    expect([...h.calls, ...off.calls, ...h.limiterKeys, ...off.limiterKeys, ...h.metrics, ...off.metrics]).toEqual([])
    // /health takes no query on the probe hosts either: answered before the query check, as before.
    expect((await h.send(`us.probe.${DIRECTOR_HOST}`, {}, '/health?x=1')).status).toBe(200)
  })
})
