// STA-19116: a timed-out attach's stray remainder of a split record must never join (or be read as)
// the next attach's line. A daemon that echoes the attach ID tags its pieces; one that doesn't
// (an older daemon) keeps today's joining, and an untagged piece is never dropped.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import { DaemonClientListeners } from '../daemon/transport/client/daemon-client-listener-registry'
import type {
  ProviderRelayAttachResult,
  ProviderRelayDetachPolicy
} from '../daemon/protocol/daemon-provider-relay-protocol'
import { ProviderRelayChannel, type ProviderRelaySink } from './provider-relay-channel'

const RELAY = 'relay-1'
const POLICY: ProviderRelayDetachPolicy = { idleStopMs: null, markers: [] }
const RECORD = '{"method":"item/completed","params":{"diff":"…long…"}}'
const FIRST = RECORD.slice(0, 20)
const REST = RECORD.slice(20)

type AttachRequest = {
  payload: { attachmentId?: string }
  answer: (result: ProviderRelayAttachResult) => void
}

function harness() {
  let emit: (event: unknown) => void = () => {}
  const attaches: AttachRequest[] = []
  const client = {
    getDaemonIdentity: () => ({ pid: 4242, launchNonce: 'daemon-start-1' }),
    getAuthenticatedConnectionGeneration: () => 1,
    onEvent: (listener: (event: unknown) => void) => {
      emit = listener
      return () => {}
    },
    connectedListeners: new DaemonClientListeners<() => void>(),
    onConnectionClosed: () => () => {},
    request: (type: string, payload: AttachRequest['payload']) =>
      new Promise((resolve) => {
        if (type === 'relayAttach') {
          attaches.push({ payload, answer: resolve })
        } else {
          resolve({})
        }
      })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the channel's bind, attach and event routing call only the members stubbed above.
  const channel = new ProviderRelayChannel(client as unknown as DaemonClient)
  const lines: { seq: number; line: string }[] = []
  const events: string[] = []
  const sink: ProviderRelaySink = {
    line: (event, seq, line) => {
      lines.push({ seq, line })
      events.push(`${event}:${seq}`)
    },
    exit: () => events.push('exit'),
    ackWanted: (seq) => events.push(`ackWanted:${seq}`),
    disconnected: () => {},
    hostStopped: () => {},
    unbound: () => {}
  }
  channel.bind(RELAY, sink)
  const piece = (seq: number, line: string, extra: Record<string, unknown> = {}): void =>
    emit({ type: 'event', event: 'relayData', sessionId: RELAY, payload: { seq, line, ...extra } })
  const send = (event: string, payload: Record<string, unknown>): void =>
    emit({ type: 'event', event, sessionId: RELAY, payload })
  /** A first attach that stalls (never answered), then a newer one the daemon answers tagged. */
  const supersede = async (): Promise<{ stale: string; current: string }> => {
    void channel.attach(RELAY, 6, POLICY)
    const retry = channel.attach(RELAY, 6, POLICY)
    const stale = attaches[0]!.payload.attachmentId!
    const current = attaches[1]!.payload.attachmentId!
    attaches[1]!.answer(attachResult(current))
    await retry
    return { stale, current }
  }
  return { channel, attaches, lines, events, piece, send, supersede, emit }
}

function attachResult(attachmentId?: string): ProviderRelayAttachResult {
  return {
    replayThroughSeq: 7,
    pending: [],
    maxClientRequestId: null,
    initializeResultSent: false,
    stderrTail: '',
    exit: null,
    ...(attachmentId === undefined ? {} : { attachmentId })
  }
}

describe('provider relay pieces from a superseded attach', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('drops a timed-out attach’s stray remainder and delivers the retry’s intact copy once', async () => {
    const { channel, attaches, lines, piece } = harness()
    void channel.attach(RELAY, 6, POLICY)
    const first = attaches[0]!.payload.attachmentId
    expect(first).toEqual(expect.any(String))
    // The first attach got its record's first piece out, then stalled past the request timeout.
    piece(7, FIRST, { more: true, attachmentId: first })

    const retry = channel.attach(RELAY, 6, POLICY)
    const second = attaches[1]!.payload.attachmentId
    expect(second).not.toBe(first)
    // The old remainder still arrives on the same socket, then the retry's replay.
    piece(7, REST, { attachmentId: first })
    piece(7, FIRST, { more: true, attachmentId: second })
    piece(7, REST, { attachmentId: second })
    attaches[1]!.answer(attachResult(second))
    await retry

    expect(lines).toEqual([{ seq: 7, line: RECORD }])
  })
})
