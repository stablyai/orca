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
    getWebSockets: (tag?: string) =>
      sockets.filter((ws) => tag === undefined || ws.tags.includes(tag))
  }
  const start = () => new SpliceRelay(state as never, env as never)
  return { sockets, start, object: start() }
}

async function fullHost(
  vars: Record<string, string> = { SLOT_RECLAIM_SILENT_MS: String(SILENT_MS) }
) {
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
  const { assignmentEpoch } = (await h.relay.directorAssign({
    userId: USER,
    relayHostId: h.key.relayHostId,
    cellUrl: EDGE_URL
  })) as { assignmentEpoch: number }
  const control = await h.activate(assignmentEpoch)
  const { database } = Reflect.get(h.relay, 'store') as ObjectStore
  const credentials = new RelayCredentialStore(database)
  const pair = async (device: string) => {
    await credentials.recordDirectAuthorization({
      userId: USER,
      relayHostId: h.key.relayHostId,
      relayDeviceId: device,
      directAuthId: `direct-${device}`,
      owningControlGeneration: 1,
      deadline: Date.now() + MINUTE
    })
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
      object().object.fetch(
        new Request('https://edge.internal/', {
          headers: { 'x-edge-kind': kind, 'x-edge-conn-id': connId, 'x-edge-place': `AS/${kind}` }
        })
      )
    await upgrade('phone')
    const phone = object().sockets.at(-1)!
    await object().object.webSocketMessage(
      phone as never,
      JSON.stringify({ type: 'relay-auth', v: 1, mode: 'connect', credential: token })
    )
    const open = control.sent.findLast(
      (frame) => frame.type === 'conn-open' && frame.connId === connId
    )
    const attach = async () => {
      await upgrade('data')
      const data = object().sockets.at(-1)!
      if (open) {
        const session = (await Reflect.get(h.relay, 'readSession').call(h.relay)) as {
          generation: number
        }
        await object().object.webSocketMessage(
          data as never,
          JSON.stringify({
            type: 'host-data-auth',
            v: 1,
            connTicket: open.connTicket,
            generation: session.generation
          })
        )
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
  const conns = () =>
    Reflect.get(h.relay, 'conns').call(h.relay) as Promise<Record<string, unknown>>
  return {
    ...h,
    control,
    assignmentEpoch,
    credentials,
    database,
    metrics,
    pair,
    dial,
    resume,
    conns,
    useStub: (next: typeof stub) => {
      stub = next
    }
  }
}

type Host = Awaited<ReturnType<typeof fullHost>>

// Device `a` holds `mine` slots, `b` the rest.
async function fill(host: Host, mine = 1) {
  await host.pair('a')
  await host.pair('b')
  const slots: Awaited<ReturnType<Host['resume']>>[] = []
  for (let i = 0; i < 32; i++) {
    slots.push(await host.resume(i < mine ? 'a' : 'b'))
  }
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
function gate() {
  let open = () => {}
  const passed = new Promise<void>((resolve) => {
    open = resolve
  })
  return { open: () => open(), passed }
}

const elapse = (ms: number) => vi.setSystemTime(Date.now() + ms)

beforeEach(() => {
  vi.useFakeTimers()
  stubObjectGlobals()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('a full host', () => {
  it('never takes a slot from another device, however silent', async () => {
    const host = await fullHost()
    const slots = await fill(host)
    await host.pair('c')
    elapse(4 * MINUTE)
    expect((await host.resume('c')).code).toBe(4429)
    expect(slots.every((slot) => slot.phone.closed === null)).toBe(true)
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
    const held = new Promise<void>((resolve) => {
      answer = resolve
    })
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
    const { inviteToken } = await host.credentials.createInvite(
      { userId: USER, relayHostId: host.key.relayHostId },
      'a'
    )
    elapse(SILENT_MS)
    expect((await host.dial(inviteToken)).code).toBe(4429)
    expect(mine.phone.closed).toBeNull()
  })
})

describe('pruning a full host', () => {
  // The liveness calls take a round trip: what changes meanwhile must survive the write after them.
  it('keeps a phone admitted, and drops one that left, while another dial prunes', async () => {
    const host = await fullHost({})
    const slots = await fill(host)
    slots[1].object().object.closeSplice(slots[1].connId, 4408, '')
    let release = () => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    let calls = 0
    host.useStub((object) => ({
      isAlive: async (id: string, detail?: boolean) => {
        const answer = await object.isAlive(id, detail)
        if (calls++ < 32) {
          await held
        }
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

describe('a control that changes during the calls', () => {
  it("keeps a phone admitted while the old control's waiting phones are closed", async () => {
    const host = await fullHost({})
    await host.pair('a')
    const send = host.control.send.bind(host.control)
    host.control.send = (text) => {
      if (!text.includes('conn-open')) {
        send(text)
      }
    }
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
