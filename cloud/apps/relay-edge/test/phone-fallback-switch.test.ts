// Catches the off switch refusing phones it must not, or a storage fault turning into an outage.
import { describe, expect, it, vi } from 'vitest'

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    constructor(
      readonly ctx: unknown,
      readonly env: unknown
    ) {}
  }
}))
const { default: worker } = await import('../src/index')

const PHONE = '/v1/connect/AbCdEfGhIjKlMnOp'
const DATA = '/v1/host/data/AbCdEfGhIjKlMnOp.0.AAAAAAAAAAAAAAAAAAAAAA'
const MARKED = { 'x-orca-relay-fallback': '1' }

async function upgrade(
  read: (() => Promise<string | null>) | null,
  path: string,
  headers: Record<string, string> = {}
) {
  let reads = 0
  let objects = 0
  const metrics: string[] = []
  const namespace = {
    idFromName: (name: string) => name,
    get: () => {
      objects++
      return {
        fetch: async () => new Response(null, { status: 204 }),
        allocateConnId: async (id: string) => `${id}.0.conn`
      }
    }
  }
  const bindings = {
    EDGE_BACKEND: 'spike',
    SPIKE_DEBUG: '1',
    RELAY_JWKS: '{"keys":[]}',
    RELAY_JWT_AUDIENCE: 'orca-relay',
    PING_INTERVAL_MS: '30000',
    SILENCE_TIMEOUT_MS: '75000',
    ORPHAN_GRACE_MS: '30000',
    HOST_RELAY: namespace,
    SPLICE_RELAY: namespace,
    METRICS: {
      writeDataPoint: ({ blobs }: { blobs: string[] }) => metrics.push(`${blobs[0]}:${blobs[1]}`)
    },
    ...(read ? { EDGE_SWITCHES: { get: () => (reads++, read()) } } : {})
  }
  const request = new Request(`https://edge.relay.example${path}`, {
    headers: { upgrade: 'websocket', ...headers }
  })
  const { status } = await Reflect.apply(worker.fetch, worker, [request, bindings])
  return { status, reads, objects, metrics }
}

describe('phone fallback switch', () => {
  it('refuses a marked phone before any object is touched', async () => {
    const refused = await upgrade(async () => 'refuse\n', PHONE, MARKED)
    expect(refused).toMatchObject({ status: 403, objects: 0, metrics: ['phone_fallback:refused'] })
  })

  it.each([
    ['an unmarked phone', PHONE, {}, 204],
    ['a desktop data socket', DATA, MARKED, 204],
    ['a desktop control socket', '/v1/host/control', MARKED, 401]
  ])('never reads the switch for %s', async (_who, path, headers, status) => {
    const other = await upgrade(async () => 'refuse', path, headers)
    expect(other).toMatchObject({ status, reads: 0, metrics: [] })
  })

  it.each<[string, (() => Promise<string | null>) | null, string]>([
    ['not bound', null, 'allowed'],
    ['not set', async () => null, 'allowed'],
    ['allow', async () => 'allow', 'allowed'],
    ['malformed', async () => '{"phone-fallback":"refuse"}', 'allowed'],
    ['unreadable', () => Promise.reject(new Error('KV down')), 'unreadable'],
    ['too slow', () => new Promise(() => {}), 'unreadable']
  ])('admits a marked phone when the switch is %s', async (_state, read, label) => {
    const admitted = await upgrade(read, PHONE, MARKED)
    expect(admitted).toMatchObject({ status: 204, metrics: [`phone_fallback:${label}`] })
  })
})
