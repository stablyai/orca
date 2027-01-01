// A real HostRelay object (node:sqlite) with hibernatable control sockets, for the host control
// tests. The importing test file mocks 'cloudflare:workers' (vi.mock is hoisted there).
import { createHash } from 'node:crypto'
import nacl from 'tweetnacl'
import { vi } from 'vitest'
import { HostRelay } from '../src/host-relay'
import { EDGE_URL, baseEnv, fakeObjectState } from './director-fixture'

export const USER = 'user-1'

type Attachment = Record<string, unknown> | null

// A hibernatable server socket as the object sees it: tags, attachment, sent frames, close.
export class ObjectSocket {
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
    if (this.readyState !== 1) {
      throw new Error('closed')
    }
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

export function setup(vars: Record<string, string> = {}) {
  const key = hostKey()
  const state = fakeObjectState()
  const sockets: ObjectSocket[] = []
  const ctx = {
    ...state.ctx,
    acceptWebSocket: (ws: ObjectSocket, tags: string[]) => {
      ws.tags.push(...tags)
      sockets.push(ws)
    },
    getWebSockets: (tag?: string) =>
      sockets.filter((ws) => tag === undefined || ws.tags.includes(tag))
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
  const env: Record<string, unknown> = { ...baseEnv('{"keys":[]}'), ...vars }
  let relay = new HostRelay(ctx as never, env as never)
  const claims = {
    userId: USER,
    profileId: 'profile-1',
    organizationId: '',
    relayHostId: key.relayHostId,
    exp: Date.now() + 300_000
  }

  // `caps`: the x-orca-host-capabilities header (e.g. 'client-keepalive-v1').
  const open = async (caps = '', userId = USER): Promise<ObjectSocket> => {
    await relay.fetch(
      new Request('https://edge.internal/', {
        headers: {
          'x-edge-kind': 'control',
          'x-edge-origin': EDGE_URL,
          'x-edge-claims': JSON.stringify({ ...claims, userId }),
          'x-orca-host-capabilities': caps
        }
      })
    )
    return sockets.at(-1)!
  }
  const hello = (ws: ObjectSocket, assignmentEpoch: number) =>
    relay.webSocketMessage(
      ws as never,
      JSON.stringify({
        type: 'host-hello',
        v: 1,
        relayHostId: key.relayHostId,
        assignmentEpoch,
        hostPublicKeyB64: key.publicKeyB64,
        appVersion: '1.0.0'
      })
    )
  // The proof the object expects (white-box: its attachment holds it), as a desktop would answer.
  const prove = (ws: ObjectSocket) => {
    const a = ws.attachment as { challengeId: string; expectedProof: string }
    return relay.webSocketMessage(
      ws as never,
      JSON.stringify({
        type: 'host-challenge-ack',
        challengeId: a.challengeId,
        proofB64: a.expectedProof
      })
    )
  }
  const activate = async (epoch: number, caps = '', userId = USER): Promise<ObjectSocket> => {
    const ws = await open(caps, userId)
    await hello(ws, epoch)
    await prove(ws)
    return ws
  }
  // A hibernated object woken again: new memory, same sockets and storage. The helpers above then
  // act on the new object; `relay` below is the first one.
  const wake = (): HostRelay => (relay = new HostRelay(ctx as never, env as never))
  // A code update or runtime restart: as a wake, but the sockets are gone without a close event.
  const reset = (): HostRelay => {
    sockets.length = 0
    return wake()
  }
  return { relay, state, env, key, claims, open, hello, prove, activate, wake, reset }
}
