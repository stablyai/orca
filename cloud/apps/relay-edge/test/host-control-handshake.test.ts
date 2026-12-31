// The host control handshake on a real HostRelay object (node:sqlite): every way it can stop
// short of a seat ends in an explicit close, never a socket the desktop waits out, and a relay
// failure there never closes the control that was already serving phones.
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { edgeConfig } from '../src/env'
import { OWNER_CLAIM_TTL_MS } from '../src/host-relay/host-ownership'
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

  it('a session write failure after a valid proof closes 4429 (not 4401) and keeps the serving control seated', async () => {
    const h = setup()
    const { assignmentEpoch } = (await h.relay.directorAssign({
      userId: USER,
      relayHostId: h.key.relayHostId,
      cellUrl: EDGE_URL
    })) as { assignmentEpoch: number }
    const serving = await h.activate(assignmentEpoch)
    expect(serving.attachment?.phase).toBe('active')

    const put = h.state.ctx.storage.put
    h.state.ctx.storage.put = async (k: string, v: unknown) => {
      if (k === 'session') {
        throw new Error('storage unavailable')
      }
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

  // The texts are what released desktops send, so a wording change here would silently empty the metric.
  it('counts why a desktop refused its challenge from a fixed set, never its raw text', async () => {
    const h = setup()
    const points: { blobs: string[] }[] = []
    h.env.METRICS = { writeDataPoint: (point: { blobs: string[] }) => points.push(point) }
    const { assignmentEpoch } = (await h.relay.directorAssign({
      userId: USER,
      relayHostId: h.key.relayHostId,
      cellUrl: EDGE_URL
    })) as { assignmentEpoch: number }
    const reasonFor = async (reason: string, code = 4401) => {
      const ws = await h.open()
      await h.hello(ws, assignmentEpoch)
      await h.relay.webSocketClose(ws as never, code, reason)
      return points.findLast(({ blobs }) => blobs[0] === 'control_handshake_end')?.blobs
    }
    const at = ` origin=${EDGE_URL}`
    const refused = 'invalid host challenge: '
    for (const [reason, category] of [
      [`Error: ${refused}clock_skew(offset=-38085ms)`, 'clock_skew'],
      [`${refused}transcript:issuedAt-not-future(d=38085ms)${at}`, 'clock_skew'],
      [`${refused}transcript:not-expired(d=-31000ms)${at}`, 'clock_skew'],
      [`${refused}transcript:resumeRequested${at}`, 'resume_declined'],
      [`${refused}transcript:relayOrigin${at}`, 'origin_mismatch'],
      [`${refused}transcript:assignmentEpoch+previousGeneration${at}`, 'transcript'],
      ['invalid host proof', 'proof_refused'],
      [`${refused}made-up${at}`, 'other'],
      ['', 'other']
    ]) {
      expect(await reasonFor(reason)).toEqual([
        'control_handshake_end',
        'proof',
        'dev',
        '4401',
        '',
        category
      ])
    }
    expect(await reasonFor('', 1006)).toEqual(['control_handshake_end', 'proof', 'dev', '1006', ''])
  })

  it('a connected host asking from another country keeps its URL and epoch, so its control renewal is accepted', async () => {
    const h = setup(DIRECTOR_VARS)
    const ask = (cellUrl: string, switchable: boolean) =>
      h.relay.directorAssign({ userId: USER, relayHostId: h.key.relayHostId, cellUrl, switchable })
    expect(await ask(EDGE_URL, false)).toEqual({
      outcome: 'assigned',
      cellUrl: EDGE_URL,
      assignmentEpoch: 1
    })
    await h.activate(1)
    // The hourly refresh through a VPN exit in a front door country.
    expect(await ask(FRONT_DOOR_URL, false)).toEqual({
      outcome: 'assigned',
      cellUrl: EDGE_URL,
      assignmentEpoch: 1
    })
    const renewed = await h.activate(1)
    expect(renewed.closed).toBeNull()
    expect(renewed.attachment?.phase).toBe('active')
    // A real reconnect switches; the desktop adopts that answer at once.
    expect(await ask(FRONT_DOOR_URL, true)).toEqual({
      outcome: 'assigned',
      cellUrl: FRONT_DOOR_URL,
      assignmentEpoch: 2
    })
    const stale = await h.open()
    await h.hello(stale, 1)
    expect(stale.closed).toEqual({ code: 4409, reason: 'wrong assignment epoch' })
    // Back in the first country, still connected at the new epoch: sticky there too.
    await h.activate(2)
    expect(await ask(EDGE_URL, false)).toEqual({
      outcome: 'assigned',
      cellUrl: FRONT_DOOR_URL,
      assignmentEpoch: 2
    })
  })

  it.each(['', 'client-keepalive-v1'])(
    'a control silent past the timeout does not hold the URL of a restarted host (capabilities %j)',
    async (caps) => {
      const h = setup(DIRECTOR_VARS)
      const ask = (cellUrl: string) =>
        h.relay.directorAssign({
          userId: USER,
          relayHostId: h.key.relayHostId,
          cellUrl,
          switchable: false
        })
      await ask(EDGE_URL)
      await h.activate(1, caps)
      const start = Date.now()
      const silence = edgeConfig(h.env as never).silenceTimeoutMs
      const clock = vi.spyOn(Date, 'now')
      try {
        clock.mockReturnValue(start + silence - 1_000)
        expect(await ask(FRONT_DOOR_URL)).toMatchObject({ cellUrl: EDGE_URL, assignmentEpoch: 1 })
        clock.mockReturnValue(start + silence + 1_000)
        expect(await ask(FRONT_DOOR_URL)).toMatchObject({
          cellUrl: FRONT_DOOR_URL,
          assignmentEpoch: 2
        })
      } finally {
        clock.mockRestore()
      }
    }
  )

  it('a host bumped before the sticky rule is not bumped again while connected, and its next reconnect heals it', async () => {
    const h = setup(DIRECTOR_VARS)
    const ask = (cellUrl: string, switchable?: boolean) =>
      h.relay.directorAssign({ userId: USER, relayHostId: h.key.relayHostId, cellUrl, switchable })
    await ask(EDGE_URL)
    await h.activate(1)
    // An older Worker's ask (no switchable) bumped it under the live control.
    expect(await ask(FRONT_DOOR_URL)).toMatchObject({ cellUrl: FRONT_DOOR_URL, assignmentEpoch: 2 })
    expect(await ask(EDGE_URL, false)).toMatchObject({
      cellUrl: FRONT_DOOR_URL,
      assignmentEpoch: 2
    })
    const { assignmentEpoch } = (await ask(FRONT_DOOR_URL, true)) as { assignmentEpoch: number }
    expect(assignmentEpoch).toBe(2)
    expect((await h.activate(assignmentEpoch)).attachment?.phase).toBe('active')
  })

  it('a replaced control whose peer never answers the close is not the seat phones are sent to', async () => {
    const h = setup()
    const { assignmentEpoch } = (await h.relay.directorAssign({
      userId: USER,
      relayHostId: h.key.relayHostId,
      cellUrl: EDGE_URL
    })) as { assignmentEpoch: number }
    const stalled = await h.activate(assignmentEpoch)
    const fresh = await h.activate(assignmentEpoch)
    // The stalled control is still listed (CLOSING) ahead of the new one.
    expect(stalled.closed?.code).toBe(4408)
    const seat = h.relay['sockets'].active()
    expect(seat?.ws).toBe(fresh)
    expect(stalled.attachment?.phase).not.toBe('active')
  })

  it('a concurrent proof that fails while another seats leaves no orphan mark under the live control', async () => {
    const h = setup()
    const { assignmentEpoch } = (await h.relay.directorAssign({
      userId: USER,
      relayHostId: h.key.relayHostId,
      cellUrl: EDGE_URL
    })) as { assignmentEpoch: number }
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
      if (k === 'session' && ++sessionPuts === 2) {
        throw new Error('storage unavailable')
      }
      return put(k, v)
    }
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
    h.relay['session'].forget()
    await h.relay.alarm()
    const alarm = await storage.getAlarm()
    expect(alarm === null || alarm > Date.now() + 1_000).toBe(true)
  })
})

describe('another account asking for a held host', () => {
  beforeAll(stubObjectGlobals)
  const OTHER = 'user-2'

  // The owner is connected at epoch 1 with one phone.
  async function held() {
    const h = setup(DIRECTOR_VARS)
    const relayHostId = h.key.relayHostId
    const ask = async (userId: string, cellUrl = EDGE_URL) =>
      (await h.relay.directorAssign({ userId, relayHostId, cellUrl })) as {
        cellUrl: string
        assignmentEpoch: number
      }
    await ask(USER)
    const device = (userId: string, id: string) => ({
      user_id: userId,
      relay_host_id: relayHostId,
      relay_device_id: id,
      current_hash: 'h'.repeat(43),
      current_version: 1,
      current_expires_at: Date.now() + 86_400_000,
      grace_hash: null,
      grace_version: null,
      grace_expires_at: null,
      revoked_at: null,
      updated_at: Date.now()
    })
    const store = () => h.relay['database'].store
    store()['replaceHostData']([device(USER, 'phone-1')])
    const serving = await h.activate(1)
    const phones = () =>
      store()
        .exportDevices()
        .map((d) => [d.user_id, d.relay_device_id])
    return { ...h, ask, device, store, serving, phones, relayHostId }
  }

  it('changes nothing for the owner while the host key is unproven', async () => {
    const h = await held()
    const index = structuredClone(h.state.kv.get('userIndexPending'))
    const { assignmentEpoch } = await h.ask(OTHER, FRONT_DOOR_URL)
    const ws = await h.open('', OTHER)
    await h.hello(ws, assignmentEpoch)
    const { challengeId } = ws.attachment as { challengeId: string }
    await h.relay.webSocketMessage(
      ws as never,
      JSON.stringify({ type: 'host-challenge-ack', challengeId, proofB64: `${'A'.repeat(43)}=` })
    )
    expect(ws.closed).toEqual({ code: 4401, reason: 'invalid host proof' })
    expect(h.store().assignment()).toMatchObject({ userId: USER, assignmentEpoch: 1 })
    expect(h.phones()).toEqual([[USER, 'phone-1']])
    expect(h.state.kv.get('directorCellUrl')).toBe(EDGE_URL)
    expect(h.state.kv.get('userIndexPending')).toEqual(index)
    expect(h.serving.closed).toBeNull()
    // The owner's next ask and reconnect are as before.
    expect(await h.ask(USER)).toMatchObject({ cellUrl: EDGE_URL, assignmentEpoch: 1 })
    expect((await h.activate(1)).attachment?.phase).toBe('active')
  })

  it('takes the host over once its desktop proves the host key, and the first account can switch back', async () => {
    const h = await held()
    const { assignmentEpoch } = await h.ask(OTHER, FRONT_DOOR_URL)
    const seated = await h.activate(assignmentEpoch, '', OTHER)
    expect(seated.attachment?.phase).toBe('active')
    expect(h.serving.closed?.code).toBe(4408)
    expect(h.phones()).toEqual([])
    expect(h.state.kv.get('userIndexPending')).toMatchObject({
      ops: { [USER]: 'remove', [OTHER]: 'add' }
    })
    // The placement it was told is the one it holds: re-asks and reconnects do not flap.
    expect(await h.ask(OTHER, FRONT_DOOR_URL)).toMatchObject({
      cellUrl: FRONT_DOOR_URL,
      assignmentEpoch
    })
    expect((await h.activate(assignmentEpoch, '', OTHER)).attachment?.phase).toBe('active')
    // The earlier account's epoch is dead until it asks again.
    const stale = await h.open()
    await h.hello(stale, 1)
    expect(stale.closed?.code).toBe(4409)
    const back = await h.ask(USER)
    expect((await h.activate(back.assignmentEpoch)).attachment?.phase).toBe('active')
    expect(h.store().assignment()?.userId).toBe(USER)
  })

  it('an account that lost the host mid-handshake is not seated by its late proof', async () => {
    const h = await held()
    const late = await h.open()
    await h.hello(late, 1)
    const { assignmentEpoch } = await h.ask(OTHER)
    const seated = await h.activate(assignmentEpoch, '', OTHER)
    await h.prove(late)
    expect(late.closed?.code).toBe(4409)
    expect(seated.closed).toBeNull()
  })

  it('an unproven native claim lapses; a legacy push keeps waiting and brings its devices', async () => {
    const h = await held()
    const native = await h.ask(OTHER)
    await h.relay.adminAssign(
      {
        userId: 'user-3',
        relayHostId: h.relayHostId,
        cellId: 'edge',
        assignmentEpoch: 1,
        devices: [h.device('user-3', 'phone-3')]
      },
      null
    )
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + OWNER_CLAIM_TTL_MS + 1)
    try {
      const lapsed = await h.open('', OTHER)
      await h.hello(lapsed, native.assignmentEpoch)
      expect(lapsed.closed?.code).toBe(4409)
      expect(h.phones()).toEqual([[USER, 'phone-1']])
      expect((await h.activate(1, '', 'user-3')).attachment?.phase).toBe('active')
      expect(h.phones()).toEqual([['user-3', 'phone-3']])
    } finally {
      clock.mockRestore()
    }
  })
})
