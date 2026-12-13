// A host control whose token refresh cannot be judged (no relay keys: auth unreachable or
// refusing) is held past exp + grace for a bounded time instead of being closed 4401, since its
// credential was never found bad; a verified refresh ends the hold, an invalid one still closes.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { EDGE_URL, stubObjectGlobals } from './director-fixture'

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    constructor(
      readonly ctx: unknown,
      readonly env: unknown
    ) {}
  }
}))
// The refresh verdict each test wants, in place of a real key lookup.
const verdict = vi.hoisted(() => ({ next: null as unknown }))
vi.mock('../src/jwt', async (original) => ({
  ...(await original<typeof import('../src/jwt')>()),
  verifyRelayJwt: async () => verdict.next
}))
const { USER, setup } = await import('./host-control-fixture')
const { KEYS_UNAVAILABLE_AUTH_GRACE_MS } = await import('../src/host-relay-base')
const { CONTROL_CONTINUITY_LIMITS } = await import('../../../packages/relay-contract/src/control-continuity')

const GRACE_MS = CONTROL_CONTINUITY_LIMITS.expiredAuthExistingSpliceGraceMs

async function seated() {
  const h = setup()
  const points: { blobs: string[]; doubles: number[] }[] = []
  h.env.METRICS = { writeDataPoint: (p: { blobs: string[]; doubles: number[] }) => points.push(p) }
  const { assignmentEpoch } = (await h.relay.directorAssign({ userId: USER, relayHostId: h.key.relayHostId, cellUrl: EDGE_URL })) as { assignmentEpoch: number }
  const ws = await h.activate(assignmentEpoch)
  expect(ws.attachment?.phase).toBe('active')
  // Moves the clock on with the host talking (not silent), then runs the alarm.
  const at = async (ms: number) => {
    vi.setSystemTime(ms)
    await h.relay.webSocketMessage(ws as never, JSON.stringify({ type: 'pong', t: ms }))
    await h.relay.alarm()
  }
  const refresh = (result: unknown) => {
    verdict.next = result
    return h.relay.webSocketMessage(ws as never, JSON.stringify({ type: 'auth-refresh', relayJwt: 'token' }))
  }
  const events = (name: string) => points.filter((p) => p.blobs[0] === name)
  return { h, ws, at, refresh, events, exp: h.claims.exp }
}

const KEYS_UNAVAILABLE = { ok: false, reason: 'keys_unavailable' }

describe('host control auth hold while relay keys are unavailable', () => {
  beforeAll(stubObjectGlobals)
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(1_800_000_000_000)
  })
  afterEach(() => vi.useRealTimers())

  it('without an unjudged refresh, expiry past its grace still closes 4401', async () => {
    const c = await seated()
    await c.at(c.exp + GRACE_MS + 1)
    expect(c.ws.closed).toEqual({ code: 4401, reason: 'relay authorization expired' })
    expect(c.events('auth_expired_close').map((p) => p.blobs[1])).toEqual(['never'])
  })

  it('a keys_unavailable refresh keeps the control open past exp + grace, within the bound', async () => {
    const c = await seated()
    await c.refresh(KEYS_UNAVAILABLE)
    expect(c.ws.closed).toBeNull()
    await c.at(c.exp + GRACE_MS + 1)
    expect(c.ws.closed).toBeNull()
    expect(c.ws.attachment?.authHeldUntil).toBe(c.exp + GRACE_MS + KEYS_UNAVAILABLE_AUTH_GRACE_MS)
    expect(c.events('auth_expired_held')).toHaveLength(1)
    // The next alarm is a later one (pings), not the expiry again.
    expect(await c.h.state.ctx.storage.getAlarm()).toBeGreaterThan(c.exp + GRACE_MS + 1)
    await c.at(c.exp + GRACE_MS + KEYS_UNAVAILABLE_AUTH_GRACE_MS)
    expect(c.ws.closed).toBeNull()
    // Held once: later alarms in the hold do not count it again.
    expect(c.events('auth_expired_held')).toHaveLength(1)
    // Phones still see the authorization as expired at exp.
    expect(Reflect.apply(Reflect.get(c.h.relay, 'authActive') as (a: unknown) => boolean, c.h.relay, [c.ws.attachment])).toBe(false)
  })

  it('when the hold runs out the control closes 4401, labelled keys_unavailable', async () => {
    const c = await seated()
    await c.refresh(KEYS_UNAVAILABLE)
    await c.at(c.exp + GRACE_MS + 1)
    // More unjudged retries during the hold never push its end out.
    await c.refresh(KEYS_UNAVAILABLE)
    await c.at(c.exp + GRACE_MS + KEYS_UNAVAILABLE_AUTH_GRACE_MS + 1)
    expect(c.ws.closed).toEqual({ code: 4401, reason: 'relay authorization expired' })
    expect(c.events('auth_expired_close').map((p) => p.blobs[1])).toEqual(['keys_unavailable'])
  })

  it('a silent host is still closed for silence, held or not', async () => {
    const c = await seated()
    await c.refresh(KEYS_UNAVAILABLE)
    await c.at(c.exp + GRACE_MS + 1)
    expect(c.ws.closed).toBeNull()
    // No frames from the host after this point.
    vi.setSystemTime(c.exp + GRACE_MS + 1 + 76_000)
    await c.h.relay.alarm()
    expect(c.ws.closed).toEqual({ code: 4408, reason: 'control silence timeout' })
  })

  it('an invalid refresh closes 4401 at once, as before', async () => {
    const c = await seated()
    await c.refresh(KEYS_UNAVAILABLE)
    await c.refresh({ ok: false, reason: 'invalid' })
    expect(c.ws.closed).toEqual({ code: 4401, reason: 'refresh identity changed' })
  })

  it('a verified refresh ends the hold: an extended token runs on, an unextended one closes on its own expiry', async () => {
    const c = await seated()
    await c.refresh(KEYS_UNAVAILABLE)
    await c.at(c.exp + GRACE_MS + 1)
    const claims = { ...c.h.claims, exp: c.exp + 3_600_000 }
    await c.refresh({ ok: true, claims })
    expect(c.ws.attachment?.keysUnavailableAt).toBeUndefined()
    expect(c.ws.attachment?.authHeldUntil).toBeUndefined()
    await c.at(c.exp + GRACE_MS + KEYS_UNAVAILABLE_AUTH_GRACE_MS + 1)
    expect(c.ws.closed).toBeNull()

    // Same token judged valid but not extended: the hold is gone and its expiry applies.
    const d = await seated()
    await d.refresh(KEYS_UNAVAILABLE)
    await d.at(d.exp + GRACE_MS + 1)
    await d.refresh({ ok: true, claims: d.h.claims })
    await d.at(d.exp + GRACE_MS + 2)
    expect(d.ws.closed).toEqual({ code: 4401, reason: 'relay authorization expired' })
    expect(d.events('auth_expired_close').map((p) => p.blobs[1])).toEqual(['never'])
  })
})
