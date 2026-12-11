// The host control handshake on a real HostRelay object (node:sqlite): every way it can stop
// short of a seat ends in an explicit close, never a socket the desktop waits out, and a relay
// failure there never closes the control that was already serving phones.
import { createHash } from 'node:crypto'
import nacl from 'tweetnacl'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { EDGE_URL, baseEnv, fakeObjectState, stubObjectGlobals } from './director-fixture'

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    constructor(
      readonly ctx: unknown,
      readonly env: unknown
    ) {}
  }
}))
const { HostRelay } = await import('../src/host-relay')

const USER = 'user-1'

type Attachment = Record<string, unknown> | null

// A hibernatable server socket as the object sees it: tags, attachment, sent frames, close.
class ObjectSocket {
  attachment: Attachment = null
  readonly sent: Record<string, unknown>[] = []
  closed: { code: number; reason: string } | null = null
  // A relay-initiated close stays CLOSING (and listed) until the peer answers, which a stalled one never does.
  readyState = 1
  constructor(readonly tags: string[]) {}
  serializeAttachment(a: Attachment): void {
    this.attachment = structuredClone(a)
  }
  deserializeAttachment(): Attachment {
    return structuredClone(this.attachment)
  }
  send(text: string): void {
    if (this.readyState !== 1) { throw new Error('closed') }
    this.sent.push(JSON.parse(text) as Record<string, unknown>)
  }
  close(code: number, reason: string): void {
    this.closed ??= { code, reason }
    this.readyState = 2
  }
}

function hostKey() {
  const keys = nacl.box.keyPair()
  const relayHostId = createHash('sha256').update(keys.publicKey).digest('base64url').slice(0, 16)
  return { relayHostId, publicKeyB64: Buffer.from(keys.publicKey).toString('base64') }
}

function setup() {
  const key = hostKey()
  const state = fakeObjectState()
  const sockets: ObjectSocket[] = []
  const ctx = {
    ...state.ctx,
    acceptWebSocket: (ws: ObjectSocket, tags: string[]) => {
      ws.tags.push(...tags)
      sockets.push(ws)
    },
    getWebSockets: (tag?: string) => sockets.filter((ws) => tag === undefined || ws.tags.includes(tag))
  }
  vi.stubGlobal(
    'WebSocketPair',
    class {
      0 = {}
      1 = new ObjectSocket([])
    }
  )
  const Base = Response
  vi.stubGlobal(
    'Response',
    class extends Base {
      constructor(body?: BodyInit | null, init?: ResponseInit & { webSocket?: unknown }) {
        super(body, init?.status === 101 ? { ...init, status: 200 } : init)
      }
    }
  )
  const env: Record<string, unknown> = { ...baseEnv('{"keys":[]}') }
  const relay = new HostRelay(ctx as never, env as never)
  const claims = { userId: USER, profileId: 'profile-1', organizationId: '', relayHostId: key.relayHostId, exp: Date.now() + 300_000 }

  const open = async (): Promise<ObjectSocket> => {
    await relay.fetch(
      new Request('https://edge.internal/', {
        headers: { 'x-edge-kind': 'control', 'x-edge-origin': EDGE_URL, 'x-edge-claims': JSON.stringify(claims) }
      })
    )
    return sockets.at(-1)!
  }
  const hello = (ws: ObjectSocket, assignmentEpoch: number) =>
    relay.webSocketMessage(
      ws as never,
      JSON.stringify({ type: 'host-hello', v: 1, relayHostId: key.relayHostId, assignmentEpoch, hostPublicKeyB64: key.publicKeyB64, appVersion: '1.0.0' })
    )
  // The proof the object expects (white-box: its attachment holds it), as a desktop would answer.
  const prove = (ws: ObjectSocket) => {
    const a = ws.attachment as { challengeId: string; expectedProof: string }
    return relay.webSocketMessage(ws as never, JSON.stringify({ type: 'host-challenge-ack', challengeId: a.challengeId, proofB64: a.expectedProof }))
  }
  const activate = async (epoch: number): Promise<ObjectSocket> => {
    const ws = await open()
    await hello(ws, epoch)
    await prove(ws)
    return ws
  }
  return { relay, state, key, open, hello, prove, activate }
}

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

