// At the 8-connection cap a device may take back its own silent splice, and nobody else's. Real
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
  for (let i = 0; i < 8; i++) { slots.push(await host.resume(i < mine ? 'a' : 'b')) }
  expect(slots.map((slot) => slot.code)).toEqual(Array(8).fill('admitted'))
  return slots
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
    expect(held).toHaveLength(8)
    expect(held).toContain(next.connId)
    expect(held).not.toContain(dead.connId)
    // The replaced splice no longer authorizes anything on the host.
    expect(host.state.db.prepare('SELECT active FROM relay_connection_bases WHERE basis_conn_id = ?').get(dead.connId)).toMatchObject({ active: 0 })
    // Its late close event must not free the new splice's slot.
    await dead.object().object.webSocketClose(dead.phone as never, 1006)
    expect(Object.keys(await host.conns())).toHaveLength(8)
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
    expect(Object.keys(await host.conns())).toHaveLength(8)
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
    const ack = host.control.sent.find((frame) => frame.type === 'host-hello-ack')!
    await host.relay.webSocketClose(host.control as never, 1006, '')
    const rebound = await host.open()
    await host.relay.webSocketMessage(
      rebound as never,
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
    await host.prove(rebound)
    expect(Object.keys(await host.conns())).toHaveLength(8)
    elapse(SILENT_MS - 1_001)
    await host.resume('a')
    expect(rebound.sent.filter((frame) => frame.type === 'conn-open')).toHaveLength(0)
    elapse(1)
    await host.resume('a')
    expect(rebound.sent.filter((frame) => frame.type === 'conn-open')).toHaveLength(1)
    expect(slots[0].phone.closed).toMatchObject({ code: 4408 })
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
        if (calls++ < 8) { await held }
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
    expect(slotsFull(host)[0].doubles[8 - 1]).toBe(8)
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

  it('never judges silence below the silence timeout', async () => {
    const host = await fullHost({ SLOT_RECLAIM_SILENT_MS: '1' })
    await fill(host)
    elapse(74_999)
    expect((await host.resume('a')).code).toBe(4429)
    elapse(1)
    expect((await host.resume('a')).code).toBe('admitted')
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
    expect(point.doubles).toEqual([2, 3, 240, 1, 7, 0, 0, 0, 7, 2, 0])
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

  it('writes none with SLOT_METRICS=0', async () => {
    const host = await fullHost({ SLOT_METRICS: '0' })
    await fill(host)
    expect((await host.resume('a')).code).toBe(4429)
    expect(slotsFull(host)).toEqual([])
  })
})
