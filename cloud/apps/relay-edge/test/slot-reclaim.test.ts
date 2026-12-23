// At the 32-connection cap a device may take back its own silent splice, and nobody else's. Real
// HostRelay and SpliceRelay objects over fake sockets; workerd is covered by test/slots-workerd.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RelayCredentialStore, hashCredential } from '../../relay/src/credentials/credential-store'
import type { ObjectStore } from '../src/object-store'
import { EDGE_URL, fakeObjectState, stubObjectGlobals } from './director-fixture'

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    constructor(
      readonly ctx: unknown,
      readonly env: unknown
    ) {}
  }
}))
const { ObjectSocket, USER, setup } = await import('./host-control-fixture')
const { SpliceRelay } = await import('../src/splice-relay')

const MINUTE = 60_000
const SILENT_MS = 2 * MINUTE
type Socket = InstanceType<typeof ObjectSocket>
type Splice = InstanceType<typeof SpliceRelay>
const resumeToken = (device: string) => hashCredential(`resume-${device}`)
type Metric = { blobs: string[]; doubles: number[] }

function spliceObject(env: Record<string, unknown>) {
  const { ctx } = fakeObjectState()
  const sockets: Socket[] = []
  const kv = new Map<string, unknown>()
  const state = {
    ...ctx,
    storage: {
      ...ctx.storage,
      put: async (key: string, value: unknown) => void kv.set(key, structuredClone(value)),
      delete: async (key: string) => kv.delete(key),
      list: async () => structuredClone(kv)
    },
    waitUntil: () => {},
    acceptWebSocket: (ws: Socket, tags: string[]) => {
      ws.tags.push(...tags)
      sockets.push(ws)
    },
    getTags: (ws: Socket) => ws.tags,
    getWebSockets: (tag?: string) => sockets.filter((ws) => tag === undefined || ws.tags.includes(tag))
  }
  const start = () => new SpliceRelay(state as never, env as never)
  return { sockets, start, object: start() }
}

async function fullHost(vars: Record<string, string> = { SLOT_RECLAIM_SILENT_MS: String(SILENT_MS) }) {
  const h = setup()
  const metrics: Metric[] = []
  const splices = new Map<string, ReturnType<typeof spliceObject>>()
  // What a splice object's stub answers; a test swaps it for an older version's.
  let stub = (object: Splice): unknown => object
  Object.assign(h.env, vars, {
    METRICS: { writeDataPoint: (point: Metric) => void metrics.push(point) },
    HOST_RELAY: { idFromName: (name: string) => name, get: () => h.relay },
    SPLICE_RELAY: {
      idFromName: (name: string) => name,
      get: (name: string) => {
        return stub(splices.get(name)!.object)
      }
    }
  })
  const { assignmentEpoch } = (await h.relay.directorAssign({ userId: USER, relayHostId: h.key.relayHostId, cellUrl: EDGE_URL })) as { assignmentEpoch: number }
  const control = await h.activate(assignmentEpoch)
  const { database } = Reflect.get(h.relay, 'store') as ObjectStore
  const credentials = new RelayCredentialStore(database)
  const pair = async (device: string) => {
    await credentials.recordDirectAuthorization({ userId: USER, relayHostId: h.key.relayHostId, relayDeviceId: device, directAuthId: `direct-${device}`, owningControlGeneration: 1, deadline: Date.now() + MINUTE })
    await credentials.installCredential({
      userId: USER,
      relayHostId: h.key.relayHostId,
      relayDeviceId: device,
      reqId: `install-${device}`,
      newResumeTokenHash: hashCredential(resumeToken(device)),
      owningControlGeneration: 1,
      authorization: { mode: 'authenticated-direct', directAuthId: `direct-${device}` }
    })
  }
  let dials = 0
  const dial = async (token: string) => {
    const slot = dials % 8
    const connId = `${h.key.relayHostId}.${slot}.${String(++dials).padStart(22, '0')}`
    const name = `${h.key.relayHostId}.${slot}`
    splices.set(name, splices.get(name) ?? spliceObject(h.env))
    const object = () => splices.get(name)!
    const upgrade = (kind: string) =>
      object().object.fetch(new Request('https://edge.internal/', { headers: { 'x-edge-kind': kind, 'x-edge-conn-id': connId, 'x-edge-place': `AS/${kind}` } }))
    await upgrade('phone')
    const phone = object().sockets.at(-1)!
    await object().object.webSocketMessage(phone as never, JSON.stringify({ type: 'relay-auth', v: 1, mode: 'connect', credential: token }))
    const open = control.sent.findLast((frame) => frame.type === 'conn-open' && frame.connId === connId)
    const attach = async () => {
      await upgrade('data')
      const data = object().sockets.at(-1)!
      if (open) {
        const session = (await Reflect.get(h.relay, 'readSession').call(h.relay)) as { generation: number }
        await object().object.webSocketMessage(data as never, JSON.stringify({ type: 'host-data-auth', v: 1, connTicket: open.connTicket, generation: session.generation }))
      }
      return data
    }
    const data = open ? await attach() : null
    return {
      connId,
      object,
      phone,
      data,
      attach,
      code: phone.closed?.code ?? 'admitted',
      phoneSays: () => object().object.webSocketMessage(phone as never, 'sealed'),
      hostSays: () => object().object.webSocketMessage(data as never, 'sealed')
    }
  }
  const resume = (device: string) => dial(resumeToken(device))
  const conns = () => Reflect.get(h.relay, 'conns').call(h.relay) as Promise<Record<string, unknown>>
  return { ...h, control, assignmentEpoch, credentials, database, metrics, pair, dial, resume, conns, useStub: (next: typeof stub) => { stub = next } }
}

type Host = Awaited<ReturnType<typeof fullHost>>

// Device `a` holds `mine` slots, `b` the rest.
async function fill(host: Host, mine = 1) {
  await host.pair('a')
  await host.pair('b')
  const slots: Awaited<ReturnType<Host['resume']>>[] = []
  for (let i = 0; i < 32; i++) { slots.push(await host.resume(i < mine ? 'a' : 'b')) }
  expect(slots.map((slot) => slot.code)).toEqual(Array(32).fill('admitted'))
  return slots
}

// The desktop's control again, on a new socket, keeping its generation and splices.
async function rebind(host: Host, from = host.control): Promise<Socket> {
  const ack = from.sent.find((frame) => frame.type === 'host-hello-ack')!
  const ws = await host.open()
  await host.relay.webSocketMessage(
    ws as never,
    JSON.stringify({
      type: 'host-hello',
      v: 1,
      relayHostId: host.key.relayHostId,
      assignmentEpoch: host.assignmentEpoch,
      hostPublicKeyB64: host.key.publicKeyB64,
      appVersion: '1.0.0',
      previousGeneration: ack.generation,
      controlResumeSecret: ack.controlResumeSecret
    })
  )
  await host.prove(ws)
  return ws
}

const opens = (ws: Socket) => ws.sent.filter((frame) => frame.type === 'conn-open').map((frame) => frame.connId)
const refusedData = (host: Host) => host.metrics.filter((m) => m.blobs[0] === 'data_refused').map((m) => [m.blobs[1], m.blobs[3]])
function gate() {
  let open = () => {}
  const passed = new Promise<void>((resolve) => { open = resolve })
  return { open: () => open(), passed }
}

const elapse = (ms: number) => vi.setSystemTime(Date.now() + ms)
const slotsFull = (host: Host) => host.metrics.filter((m) => m.blobs[0] === 'slots_full')

beforeEach(() => {
  vi.useFakeTimers()
  stubObjectGlobals()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('a full host', () => {
  it('lets a device replace its own silent splice, and closes both ends 4408', async () => {
    const host = await fullHost()
    const [dead, other] = await fill(host)
    elapse(SILENT_MS)
    const next = await host.resume('a')
    expect(next.code).toBe('admitted')
    expect(dead.phone.closed).toMatchObject({ code: 4408 })
    expect(dead.data!.closed).toMatchObject({ code: 4408 })
    // The equally silent splice of another device is never touched.
    expect(other.phone.closed).toBeNull()
    const held = Object.keys(await host.conns())
    expect(held).toHaveLength(32)
    expect(held).toContain(next.connId)
    expect(held).not.toContain(dead.connId)
    // The replaced splice no longer authorizes anything on the host.
    expect(host.state.db.prepare('SELECT active FROM relay_connection_bases WHERE basis_conn_id = ?').get(dead.connId)).toMatchObject({ active: 0 })
    // Its late close event must not free the new splice's slot.
    await dead.object().object.webSocketClose(dead.phone as never, 1006)
    expect(Object.keys(await host.conns())).toHaveLength(32)
  })

  it('never takes a slot from another device, however silent', async () => {
    const host = await fullHost()
    const slots = await fill(host)
    await host.pair('c')
    elapse(4 * MINUTE)
    expect((await host.resume('c')).code).toBe(4429)
    expect(slots.every((slot) => slot.phone.closed === null)).toBe(true)
  })

  it.each<[string, (slot: Awaited<ReturnType<Host['resume']>>) => Promise<void>]>([
    ['the phone spoke', (slot) => slot.phoneSays()],
    // A phone watching a busy host sends nothing itself.
    ['the host spoke', (slot) => slot.hostSays()]
  ])('keeps the device\'s own splice while %s recently', async (_name, speak) => {
    const host = await fullHost()
    const [mine] = await fill(host)
    elapse(SILENT_MS)
    await speak(mine)
    elapse(SILENT_MS - 1)
    expect((await host.resume('a')).code).toBe(4429)
    expect(mine.phone.closed).toBeNull()
    elapse(1)
    expect((await host.resume('a')).code).toBe('admitted')
  })

  it('takes the most silent of the device\'s own splices', async () => {
    const host = await fullHost()
    const [first, second] = await fill(host, 2)
    elapse(MINUTE)
    await first.phoneSays()
    elapse(SILENT_MS)
    expect((await host.resume('a')).code).toBe('admitted')
    expect(second.phone.closed).toMatchObject({ code: 4408 })
    expect(first.phone.closed).toBeNull()
  })

  it('judges silence again as it closes: a phone that speaks meanwhile keeps its slot', async () => {
    const host = await fullHost()
    const [mine] = await fill(host)
    elapse(SILENT_MS)
    host.useStub((object) => ({
      isAlive: (id: string, detail?: boolean) => object.isAlive(id, detail),
      closeIfSilent: async (id: string, ms: number) => {
        await mine.phoneSays()
        return object.closeIfSilent(id, ms)
      }
    }))
    expect((await host.resume('a')).code).toBe(4429)
    expect(mine.phone.closed).toBeNull()
  })

  // The object's input gate keeps other events out of its storage steps, so two dials can only
  // interleave at a call to a splice object: here, while the close's answer is on its way.
  it('gives one silent slot to only one of two dials at once', async () => {
    const host = await fullHost()
    await fill(host)
    elapse(SILENT_MS)
    let answer = () => {}
    const held = new Promise<void>((resolve) => { answer = resolve })
    host.useStub((object) => ({
      isAlive: (id: string, detail?: boolean) => object.isAlive(id, detail),
      closeIfSilent: async (id: string, ms: number) => {
        const closed = await object.closeIfSilent(id, ms)
        await held
        return closed
      }
    }))
    const first = host.resume('a')
    await vi.advanceTimersByTimeAsync(0)
    const second = await host.resume('a')
    answer()
    expect([(await first).code, second.code].sort()).toEqual([4429, 'admitted'])
    expect(Object.keys(await host.conns())).toHaveLength(32)
  })

  it('refuses an invite, which proves no device, even for the same device id', async () => {
    const host = await fullHost()
    const [mine] = await fill(host)
    const { inviteToken } = await host.credentials.createInvite({ userId: USER, relayHostId: host.key.relayHostId }, 'a')
    elapse(SILENT_MS)
    expect((await host.dial(inviteToken)).code).toBe(4429)
    expect(mine.phone.closed).toBeNull()
  })

  it('still knows how long a splice was silent after its object slept, and after the host rebound', async () => {
    const host = await fullHost()
    const slots = await fill(host)
    await slots[0].phoneSays()
    await slots[0].hostSays()
    vi.advanceTimersByTime(1_000)
    for (const { object } of slots) { object().object = object().start() }
    await host.relay.webSocketClose(host.control as never, 1006, '')
    const rebound = await rebind(host)
    expect(Object.keys(await host.conns())).toHaveLength(32)
    elapse(SILENT_MS - 1_001)
    await host.resume('a')
    expect(rebound.sent.filter((frame) => frame.type === 'conn-open')).toHaveLength(0)
    elapse(1)
    await host.resume('a')
    expect(rebound.sent.filter((frame) => frame.type === 'conn-open')).toHaveLength(1)
    expect(slots[0].phone.closed).toMatchObject({ code: 4408 })
  })
})

describe('32 connections', () => {
  it('keeps to eight objects, lists at most eight of each kind to the desktop, and refuses the 33rd', async () => {
    const host = await fullHost({})
    await host.pair('a')
    const slots: Awaited<ReturnType<Host['resume']>>[] = []
    for (let i = 0; i < 20; i++) { slots.push(await host.resume('a')) }
    const send = host.control.send.bind(host.control)
    host.control.send = (text) => { if (!text.includes('conn-open')) { send(text) } }
    for (let i = 0; i < 12; i++) { slots.push(await host.resume('a')) }
    // Installed desktops reject a hello-ack with more than eight entries in either list.
    const ack = (await rebind(host)).sent.find((frame) => frame.type === 'host-hello-ack')!
    expect(ack.activeConnIds).toHaveLength(8)
    expect(ack.pendingConns).toHaveLength(8)
    expect((await host.resume('a')).code).toBe(4429)
    expect(slots.every((slot) => slot.phone.closed === null)).toBe(true)
    expect(Object.keys(await host.conns())).toHaveLength(32)
    const picked: string[] = []
    for (let i = 0; i < 64; i++) { picked.push((await host.relay.allocateConnId(host.key.relayHostId))!.split('.')[1]) }
    expect([...new Set(picked)].sort()).toEqual(['0', '1', '2', '3', '4', '5', '6', '7'])
  })
})

describe('pruning a full host', () => {
  // The liveness calls take a round trip: what changes meanwhile must survive the write after them.
  it('keeps a phone admitted, and drops one that left, while another dial prunes', async () => {
    const host = await fullHost({})
    const slots = await fill(host)
    slots[1].object().object.closeSplice(slots[1].connId, 4408, '')
    let release = () => {}
    const held = new Promise<void>((resolve) => { release = resolve })
    let calls = 0
    host.useStub((object) => ({
      isAlive: async (id: string, detail?: boolean) => {
        const answer = await object.isAlive(id, detail)
        if (calls++ < 32) { await held }
        return answer
      }
    }))
    const slow = host.resume('a')
    await vi.advanceTimersByTimeAsync(0)
    await host.relay.spliceClosed(slots[2].connId)
    const meanwhile = await host.resume('b')
    release()
    await slow
    const after = Object.keys(await host.conns())
    expect(after).toContain(meanwhile.connId)
    expect(after).not.toContain(slots[2].connId)
  })
})

describe('a splice object that fails to answer', () => {
  const failing = (host: Host, connId: string) =>
    host.useStub((object) => ({
      isAlive: async (id: string, detail?: boolean) => {
        if (id === connId) { throw new Error('overloaded') }
        return object.isAlive(id, detail)
      },
      closeSplice: async () => {}
    }))

  it('keeps its live splice: no 33rd phone gets in', async () => {
    const host = await fullHost({})
    const [mine] = await fill(host)
    failing(host, mine.connId)
    expect((await host.resume('b')).code).toBe(4429)
    elapse(74_999)
    expect((await host.resume('b')).code).toBe(4429)
    expect(Object.keys(await host.conns())).toContain(mine.connId)
  })

  it('gives up its slot when it still fails a silence timeout later', async () => {
    const host = await fullHost({})
    const [mine] = await fill(host)
    failing(host, mine.connId)
    expect((await host.resume('b')).code).toBe(4429)
    elapse(75_000)
    expect((await host.resume('b')).code).toBe('admitted')
    expect(Object.keys(await host.conns())).not.toContain(mine.connId)
  })

  it('starts over once it has answered', async () => {
    const host = await fullHost({})
    const [mine] = await fill(host)
    failing(host, mine.connId)
    await host.resume('b')
    host.useStub((object) => object)
    await host.resume('b')
    elapse(75_000)
    failing(host, mine.connId)
    expect((await host.resume('b')).code).toBe(4429)
    expect(Object.keys(await host.conns())).toContain(mine.connId)
  })
})

describe('a control that changes during the calls', () => {
  it('opens the phone on the control that rebound while a full host was pruned', async () => {
    const host = await fullHost({})
    const slots = await fill(host)
    await slots[1].object().object.closeSplice(slots[1].connId, 4408, '')
    const { open, passed } = gate()
    host.useStub((object) => ({
      isAlive: async (id: string, detail?: boolean) => {
        await passed
        return object.isAlive(id, detail)
      }
    }))
    const before = opens(host.control).length
    const dialed = host.resume('a')
    await vi.advanceTimersByTimeAsync(0)
    const rebound = await rebind(host)
    open()
    const { connId } = await dialed
    expect(opens(rebound)).toEqual([connId])
    expect(opens(host.control)).toHaveLength(before)
  })

  it('answers 4404 when the control left meanwhile', async () => {
    const host = await fullHost({})
    const slots = await fill(host)
    await slots[1].object().object.closeSplice(slots[1].connId, 4408, '')
    const { open, passed } = gate()
    host.useStub((object) => ({
      isAlive: async (id: string, detail?: boolean) => {
        await passed
        return object.isAlive(id, detail)
      }
    }))
    const dialed = host.resume('a')
    await vi.advanceTimersByTimeAsync(0)
    await host.relay.webSocketClose(host.control as never, 1006, '')
    open()
    expect((await dialed).code).toBe(4404)
    expect(Object.keys(await host.conns())).toHaveLength(31)
  })

  it('keeps a phone admitted while the old control\'s waiting phones are closed', async () => {
    const host = await fullHost({})
    await host.pair('a')
    const send = host.control.send.bind(host.control)
    host.control.send = (text) => { if (!text.includes('conn-open')) { send(text) } }
    const waiting = await host.resume('a')
    const { open, passed } = gate()
    host.useStub((object) => ({
      closeSplice: async (id: string, code: number, reason: string) => {
        await passed
        return object.closeSplice(id, code, reason)
      }
    }))
    const gone = host.relay.webSocketClose(host.control as never, 1006, '')
    await vi.advanceTimersByTimeAsync(0)
    await rebind(host)
    const meanwhile = await host.resume('a')
    open()
    await gone
    expect(Object.keys(await host.conns())).toEqual([meanwhile.connId])
    expect(waiting.phone.closed).toMatchObject({ code: 4404 })
  })
})

describe('the end of the orphan grace', () => {
  it('leaves the session of a control seated while the old splices close', async () => {
    const host = await fullHost({})
    await fill(host)
    await host.relay.webSocketClose(host.control as never, 1006, '')
    elapse(30_000)
    const { open, passed } = gate()
    let calls = 0
    host.useStub((object) => ({
      closeSplice: async (id: string, code: number, reason: string) => {
        if (calls++ < 32) { await passed }
        return object.closeSplice(id, code, reason)
      }
    }))
    const alarm = host.relay.alarm()
    await vi.advanceTimersByTimeAsync(0)
    const seated = await host.activate(host.assignmentEpoch)
    open()
    await alarm
    // Its next rebind is accepted only against the session it was given.
    await host.relay.webSocketClose(seated as never, 1006, '')
    await rebind(host, seated)
    expect(host.metrics.filter((m) => m.blobs[0] === 'control_active').map((m) => m.blobs[1])).toEqual(['new', 'new', 'rebind'])
  })

  it('clears the mark when nobody came back', async () => {
    const host = await fullHost({})
    await fill(host)
    await host.relay.webSocketClose(host.control as never, 1006, '')
    elapse(30_000)
    await host.relay.alarm()
    expect(host.state.kv.get('session')).toMatchObject({ generation: 1, orphanedAt: null })
    expect(await host.conns()).toEqual({})
  })
})

describe('a lost answer to the close', () => {
  it('closes no second splice, and the next dial takes the slot', async () => {
    const host = await fullHost()
    const [first, second] = await fill(host, 2)
    elapse(SILENT_MS)
    host.useStub((object) => ({
      isAlive: (id: string, detail?: boolean) => object.isAlive(id, detail),
      closeIfSilent: async (id: string, ms: number) => {
        await object.closeIfSilent(id, ms)
        throw new Error('connection lost')
      }
    }))
    expect((await host.resume('a')).code).toBe(4429)
    expect([first, second].filter((slot) => slot.phone.closed)).toHaveLength(1)
    expect((await host.resume('a')).code).toBe('admitted')
    expect([first, second].filter((slot) => slot.phone.closed)).toHaveLength(1)
  })
})

describe('mixed versions', () => {
  it('refuses as before while the splice object is on a version without the call', async () => {
    const host = await fullHost()
    const [mine] = await fill(host)
    elapse(SILENT_MS)
    host.useStub((object) => ({
      isAlive: async (id: string) => (await object.isAlive(id)) !== false,
      closeIfSilent: async () => { throw new TypeError('The RPC receiver does not implement the method "closeIfSilent".') }
    }))
    expect((await host.resume('a')).code).toBe(4429)
    expect(mine.phone.closed).toBeNull()
    expect(slotsFull(host)[0].doubles[8 - 1]).toBe(32)
  })

  it('treats a socket an older version forwarded for as unknown, not silent', async () => {
    const host = await fullHost()
    const [mine] = await fill(host)
    await mine.phoneSays()
    vi.advanceTimersByTime(1_000)
    // The older version keeps the fields it does not know and counts on.
    mine.phone.attachment = { ...mine.phone.attachment, sentFrames: 2 }
    mine.object().object = mine.object().start()
    elapse(SILENT_MS)
    expect((await host.resume('a')).code).toBe(4429)
    expect(mine.phone.closed).toBeNull()
  })

  it('answers an older host object\'s isAlive with a plain boolean', async () => {
    const host = await fullHost()
    const [mine] = await fill(host)
    expect(await mine.object().object.isAlive(mine.connId)).toBe(true)
  })
})

describe('slot settings', () => {
  it.each<Record<string, string>>([{}, { SLOT_RECLAIM_SILENT_MS: '0' }, { SLOT_RECLAIM_SILENT_MS: '-1' }, { SLOT_RECLAIM_SILENT_MS: '2 min' }])('refuses with %o, as before', async (vars) => {
    const host = await fullHost(vars)
    const slots = await fill(host)
    elapse(4 * MINUTE)
    expect((await host.resume('a')).code).toBe(4429)
    expect(slots.every((slot) => slot.phone.closed === null)).toBe(true)
  })

  it.each([['74999', 4429], ['75000', 'admitted']])('takes %s ms, against a 75 s silence timeout: %s', async (ms, code) => {
    const host = await fullHost({ SLOT_RECLAIM_SILENT_MS: ms })
    await fill(host)
    elapse(4 * MINUTE)
    expect((await host.resume('a')).code).toBe(code)
  })
})

describe('slot metrics', () => {
  it('counts a full host\'s slots without naming anyone', async () => {
    const host = await fullHost({})
    const [mine] = await fill(host, 3)
    elapse(4 * MINUTE)
    await mine.phoneSays()
    await host.resume('a')
    const [point] = slotsFull(host)
    expect(point.blobs.slice(0, 2)).toEqual(['slots_full', 'refused'])
    // devices, own slots, oldest s, <1m, <5m, <30m, >=30m, unknown, silent both ways, own silent, pending
    expect(point.doubles).toEqual([2, 3, 240, 1, 31, 0, 0, 0, 31, 2, 0])
    const written = JSON.stringify(host.metrics)
    for (const secret of [host.key.relayHostId, USER, mine.connId, resumeToken('a')]) { expect(written).not.toContain(secret) }
  })

  it('times a desktop that arrives after the attach deadline', async () => {
    const host = await fullHost({})
    await host.pair('a')
    const send = host.control.send.bind(host.control)
    let ticket = ''
    host.control.send = (text) => {
      const frame = JSON.parse(text) as { type?: string; connId?: string }
      if (frame.type === 'conn-open') { ticket = frame.connId! }
      else { send(text) }
    }
    const slow = await host.resume('a')
    elapse(10_000)
    await slow.object().object.alarm()
    expect(slow.phone.closed).toMatchObject({ code: 4404, reason: 'attach-timeout' })
    elapse(1_500)
    const data = await slow.attach()
    expect(ticket).toBe(slow.connId)
    expect(data.closed).toMatchObject({ code: 4401 })
    expect(host.metrics.find((m) => m.blobs[0] === 'attach_timeout')?.blobs[1]).toBe('no_data')
    expect(host.metrics.find((m) => m.blobs[0] === 'data_refused')).toMatchObject({ blobs: ['data_refused', 'late:timeout', 'dev', '', 'AS/data'], doubles: [1_500] })
  })

  it('shows a desktop whose good ticket the host object no longer honours', async () => {
    const host = await fullHost({})
    await host.pair('a')
    const saveConns = Reflect.get(host.relay, 'saveConns') as (conns: unknown) => Promise<void>
    const send = host.control.send.bind(host.control)
    host.control.send = (text) => {
      send(text)
      if (text.includes('conn-open')) { void saveConns.call(host.relay, {}) }
    }
    const lost = await host.resume('a')
    expect(lost.data!.closed).toMatchObject({ code: 4401 })
    expect(refusedData(host)).toEqual([['host_refused', '4401']])
  })

  it.each<[string, (slot: Awaited<ReturnType<Host['resume']>>) => Promise<unknown>]>([
    ['late:phone_gone', ({ object, phone }) => object().object.webSocketClose(phone as never, 1006)],
    ['late:data_gone', async ({ object, connId }) => {
      await object().object.fetch(new Request('https://edge.internal/', { headers: { 'x-edge-kind': 'data', 'x-edge-conn-id': connId } }))
      await object().object.webSocketClose(object().sockets.at(-1) as never, 1006)
    }],
    // The close is what wakes the object, so nothing is cached yet.
    ['late:closed', async ({ object, connId }) => {
      object().object = object().start()
      await object().object.closeSplice(connId, 4404, '')
    }]
  ])('says why the connection a desktop came late for had ended: %s', async (label, end) => {
    const host = await fullHost({})
    await host.pair('a')
    const send = host.control.send.bind(host.control)
    host.control.send = (text) => { if (!text.includes('conn-open')) { send(text) } }
    const waiting = await host.resume('a')
    await end(waiting)
    await waiting.attach()
    expect(refusedData(host)).toEqual([[label, '']])
  })

  it('counts a slot as reclaimed only when the phone gets it', async () => {
    const host = await fullHost()
    await fill(host)
    elapse(SILENT_MS)
    host.useStub((object) => ({
      isAlive: (id: string, detail?: boolean) => object.isAlive(id, detail),
      closeIfSilent: async (id: string, ms: number) => {
        const closed = await object.closeIfSilent(id, ms)
        // Another phone is admitted in its place while the answer is on its way.
        const conns = (await host.conns()) as Record<string, unknown>
        const saveConns = Reflect.get(host.relay, 'saveConns') as (conns: unknown) => Promise<void>
        await saveConns.call(host.relay, { ...conns, [`${host.key.relayHostId}.0.${'9'.repeat(22)}`]: conns[id] })
        return closed
      }
    }))
    expect((await host.resume('a')).code).toBe(4429)
    expect(slotsFull(host).map((m) => m.blobs[1])).toEqual(['refused'])
  })

  it('counts no reclaimed slot for a phone whose desktop left meanwhile', async () => {
    const host = await fullHost()
    await fill(host)
    elapse(SILENT_MS)
    host.useStub((object) => ({
      isAlive: (id: string, detail?: boolean) => object.isAlive(id, detail),
      closeIfSilent: async (id: string, ms: number) => {
        await host.relay.webSocketClose(host.control as never, 1006, '')
        return object.closeIfSilent(id, ms)
      }
    }))
    expect((await host.resume('a')).code).toBe(4404)
    expect(slotsFull(host)).toEqual([])
  })

  it('never lets a failure to count decide an admission', async () => {
    const host = await fullHost({})
    await fill(host)
    host.useStub(() => ({ isAlive: async () => Object.defineProperty({}, 'ageMs', { get: () => { throw new Error('census') } }) }))
    expect((await host.resume('a')).code).toBe(4429)
  })

  it('writes none with SLOT_METRICS=0', async () => {
    const host = await fullHost({ SLOT_METRICS: '0' })
    await fill(host)
    expect((await host.resume('a')).code).toBe(4429)
    expect(slotsFull(host)).toEqual([])
  })
})
