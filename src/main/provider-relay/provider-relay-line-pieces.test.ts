// STA-19116: a timed-out attach's stray remainder of a split record must never join (or be read as)
// the next attach's line. A daemon that echoes the attach ID tags its pieces; one that doesn't
// (an older daemon) keeps today's joining, and an untagged piece is never dropped.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DaemonClient } from '../daemon/transport/client/daemon-client'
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
  const sink: ProviderRelaySink = {
    line: (_event, seq, line) => lines.push({ seq, line }),
    exit: () => {},
    ackWanted: () => {},
    disconnected: () => {},
    unbound: () => {}
  }
  channel.bind(RELAY, sink)
  const piece = (seq: number, line: string, extra: Record<string, unknown> = {}): void =>
    emit({ type: 'event', event: 'relayData', sessionId: RELAY, payload: { seq, line, ...extra } })
  return { channel, attaches, lines, piece }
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

  it('new app with an older daemon: untagged pieces join exactly as before', async () => {
    const { channel, attaches, lines, piece } = harness()
    const attached = channel.attach(RELAY, 6, POLICY)
    // An older daemon ignores the ID: no echo, no tags.
    attaches[0]!.answer(attachResult())
    await attached
    piece(7, FIRST, { more: true })
    piece(7, REST)
    piece(8, '{"y":1}')

    expect(lines).toEqual([
      { seq: 7, line: RECORD },
      { seq: 8, line: '{"y":1}' }
    ])
    expect(channel.linePieces.untaggedOnTaggedAttach(RELAY)).toBe(0)
  })

  it('never drops an untagged piece on a tagged attach: it is joined, counted and logged', async () => {
    const { channel, attaches, lines, piece } = harness()
    const attached = channel.attach(RELAY, 6, POLICY)
    const id = attaches[0]!.payload.attachmentId
    attaches[0]!.answer(attachResult(id))
    await attached
    piece(7, FIRST, { more: true, attachmentId: id })
    piece(7, REST)

    expect(lines).toEqual([{ seq: 7, line: RECORD }])
    expect(channel.linePieces.untaggedOnTaggedAttach(RELAY)).toBe(1)
    expect(console.warn).toHaveBeenCalledTimes(1)
  })

  it('sends the attach ID only as an extra field an older daemon ignores', () => {
    const { channel, attaches } = harness()
    void channel.attach(RELAY, 6, POLICY, true)
    expect(attaches[0]!.payload).toEqual({
      relayId: RELAY,
      fromSeq: 6,
      policy: POLICY,
      kept: true,
      attachmentId: expect.any(String)
    })
  })
})
