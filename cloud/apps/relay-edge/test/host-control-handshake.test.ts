// The host control handshake on a real HostRelay object (node:sqlite): every way it can stop
// short of a seat ends in an explicit close, never a socket the desktop waits out, and a relay
// failure there never closes the control that was already serving phones.
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { DIRECTOR_VARS, EDGE_URL, FRONT_DOOR_URL, stubObjectGlobals } from './director-fixture'

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    constructor(
      readonly ctx: unknown,
      readonly env: unknown
    ) {}
  }
}))
const { USER, setup } = await import('./host-control-fixture')

describe('host control handshake', () => {
  beforeAll(stubObjectGlobals)

  it('a storage failure after the hello closes 4429 now, not at the desktop connect deadline', async () => {
    const h = setup()
    const { assignmentEpoch } = (await h.relay.directorAssign({ userId: USER, relayHostId: h.key.relayHostId, cellUrl: EDGE_URL })) as { assignmentEpoch: number }
    const get = h.state.ctx.storage.get
    h.state.ctx.storage.get = async (k: string) => {
      if (k === 'session') { throw new Error('storage unavailable') }
      return get(k)
    }
    const ws = await h.open()
    // A resume request reads the stored session to decide rebind (from storage after a wake).
    Reflect.set(h.relay, 'sessionCache', undefined)
    await h.relay.webSocketMessage(
      ws as never,
      JSON.stringify({
        type: 'host-hello',
        v: 1,
        relayHostId: h.key.relayHostId,
        assignmentEpoch,
        hostPublicKeyB64: h.key.publicKeyB64,
        appVersion: '1.0.0',
        previousGeneration: 1,
        controlResumeSecret: 'A'.repeat(43)
      })
    )
    expect(ws.closed).toEqual({ code: 4429, reason: 'relay temporarily unavailable' })
    expect(ws.sent).toEqual([])
  })

  it('a session write failure after a valid proof closes 4429 (not 4401) and keeps the serving control seated', async () => {
    const h = setup()
    const { assignmentEpoch } = (await h.relay.directorAssign({ userId: USER, relayHostId: h.key.relayHostId, cellUrl: EDGE_URL })) as { assignmentEpoch: number }
    const serving = await h.activate(assignmentEpoch)
    expect(serving.attachment?.phase).toBe('active')

    const put = h.state.ctx.storage.put
    h.state.ctx.storage.put = async (k: string, v: unknown) => {
      if (k === 'session') { throw new Error('storage unavailable') }
      return put(k, v)
    }
    const next = await h.open()
    await h.hello(next, assignmentEpoch)
    await h.prove(next)
    expect(next.closed).toEqual({ code: 4429, reason: 'relay temporarily unavailable' })
    expect(next.sent.map((m) => m.type)).toEqual(['host-challenge'])
    // The control phones were reaching is untouched.
    expect(serving.closed).toBeNull()
    expect(serving.attachment?.phase).toBe('active')
  })

  it('a connected host asking from another country keeps its URL and epoch, so its control renewal is accepted', async () => {
    const h = setup(DIRECTOR_VARS)
    const ask = (cellUrl: string, switchable: boolean) => h.relay.directorAssign({ userId: USER, relayHostId: h.key.relayHostId, cellUrl, switchable })
    expect(await ask(EDGE_URL, false)).toEqual({ outcome: 'assigned', cellUrl: EDGE_URL, assignmentEpoch: 1 })
    await h.activate(1)
    // The hourly refresh through a VPN exit in a front door country.
    expect(await ask(FRONT_DOOR_URL, false)).toEqual({ outcome: 'assigned', cellUrl: EDGE_URL, assignmentEpoch: 1 })
    const renewed = await h.activate(1)
    expect(renewed.closed).toBeNull()
    expect(renewed.attachment?.phase).toBe('active')
    // A real reconnect switches; the desktop adopts that answer at once.
    expect(await ask(FRONT_DOOR_URL, true)).toEqual({ outcome: 'assigned', cellUrl: FRONT_DOOR_URL, assignmentEpoch: 2 })
    const stale = await h.open()
    await h.hello(stale, 1)
    expect(stale.closed).toEqual({ code: 4409, reason: 'wrong assignment epoch' })
    // Back in the first country, still connected at the new epoch: sticky there too.
    await h.activate(2)
    expect(await ask(EDGE_URL, false)).toEqual({ outcome: 'assigned', cellUrl: FRONT_DOOR_URL, assignmentEpoch: 2 })
  })

  it.each(['', 'client-keepalive-v1'])('a control silent past the timeout does not hold the URL of a restarted host (capabilities %j)', async (caps) => {
    const h = setup(DIRECTOR_VARS)
    const ask = (cellUrl: string) => h.relay.directorAssign({ userId: USER, relayHostId: h.key.relayHostId, cellUrl, switchable: false })
    await ask(EDGE_URL)
    await h.activate(1, caps)
    const start = Date.now()
    const silence = (Reflect.get(h.relay, 'config') as { silenceTimeoutMs: number }).silenceTimeoutMs
    const clock = vi.spyOn(Date, 'now')
    try {
      clock.mockReturnValue(start + silence - 1_000)
      expect(await ask(FRONT_DOOR_URL)).toMatchObject({ cellUrl: EDGE_URL, assignmentEpoch: 1 })
      clock.mockReturnValue(start + silence + 1_000)
      expect(await ask(FRONT_DOOR_URL)).toMatchObject({ cellUrl: FRONT_DOOR_URL, assignmentEpoch: 2 })
    } finally {
      clock.mockRestore()
    }
  })

  it('a host bumped before the sticky rule is not bumped again while connected, and its next reconnect heals it', async () => {
    const h = setup(DIRECTOR_VARS)
    const ask = (cellUrl: string, switchable?: boolean) => h.relay.directorAssign({ userId: USER, relayHostId: h.key.relayHostId, cellUrl, switchable })
    await ask(EDGE_URL)
    await h.activate(1)
    // An older Worker's ask (no switchable) bumped it under the live control.
    expect(await ask(FRONT_DOOR_URL)).toMatchObject({ cellUrl: FRONT_DOOR_URL, assignmentEpoch: 2 })
    expect(await ask(EDGE_URL, false)).toMatchObject({ cellUrl: FRONT_DOOR_URL, assignmentEpoch: 2 })
    const { assignmentEpoch } = (await ask(FRONT_DOOR_URL, true)) as { assignmentEpoch: number }
    expect(assignmentEpoch).toBe(2)
    expect((await h.activate(assignmentEpoch)).attachment?.phase).toBe('active')
  })

  it('a replaced control whose peer never answers the close is not the seat phones are sent to', async () => {
    const h = setup()
    const { assignmentEpoch } = (await h.relay.directorAssign({ userId: USER, relayHostId: h.key.relayHostId, cellUrl: EDGE_URL })) as { assignmentEpoch: number }
    const stalled = await h.activate(assignmentEpoch)
    const fresh = await h.activate(assignmentEpoch)
    // The stalled control is still listed (CLOSING) ahead of the new one.
    expect(stalled.closed?.code).toBe(4408)
    const seat = Reflect.apply(Reflect.get(h.relay, 'activeControl') as () => { ws: unknown } | null, h.relay, [])
    expect(seat?.ws).toBe(fresh)
    expect(stalled.attachment?.phase).not.toBe('active')
  })

  it('a concurrent proof that fails while another seats leaves no orphan mark under the live control', async () => {
    const h = setup()
    const { assignmentEpoch } = (await h.relay.directorAssign({ userId: USER, relayHostId: h.key.relayHostId, cellUrl: EDGE_URL })) as { assignmentEpoch: number }
    const seating = await h.open()
    const failing = await h.open()
    await h.hello(seating, assignmentEpoch)
    await h.hello(failing, assignmentEpoch)
    const storage = h.state.ctx.storage
    const { get, put } = storage
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    let held = false
    storage.get = async (k: string) => {
      if (k === 'conns' && !held) {
        held = true
        await gate
      }
      return get(k)
    }
    let sessionPuts = 0
    storage.put = async (k: string, v: unknown) => {
      if (k === 'session' && ++sessionPuts === 2) { throw new Error('storage unavailable') }
      return put(k, v)
    }
    Reflect.set(h.relay, 'connsCache', null)
    // The first proof saves its seat, then waits on its splice bookkeeping.
    const first = h.prove(seating)
    await vi.waitFor(() => expect(held).toBe(true))
    // The second fails to save, and finds no active control yet: it marks the session orphaned.
    await h.prove(failing)
    expect(failing.closed?.code).toBe(4429)
    release()
    await first
    expect(seating.attachment?.phase).toBe('active')
    const session = (await get('session')) as { orphanedAt: number | null }
    expect(session.orphanedAt).toBeNull()
    // Even with a stale mark, a live seat never re-arms the alarm at once.
    await put('session', { ...session, orphanedAt: 1 })
    Reflect.set(h.relay, 'sessionCache', undefined)
    await h.relay.alarm()
    const alarm = await storage.getAlarm()
    expect(alarm === null || alarm > Date.now() + 1_000).toBe(true)
  })
})

