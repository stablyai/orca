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
import {
  ProviderRelayAttachment,
  type ProviderRelayStream
} from '../daemon/provider-relay/provider-relay-attachment'
import {
  BINARY_STREAM_FRAMING,
  createBinaryStreamFrameReader
} from '../daemon/transport/framing/daemon-stream-binary-framing'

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

  it('sends the attach ID and guide reader version as extra fields an older daemon ignores', () => {
    const { channel, attaches } = harness()
    void channel.attach(RELAY, 6, POLICY, true)
    expect(attaches[0]!.payload).toEqual({
      relayId: RELAY,
      fromSeq: 6,
      policy: POLICY,
      kept: true,
      guideReader: 1,
      attachmentId: expect.any(String)
    })
  })

  it('drops a superseded attach’s whole lines of every kind, and counts and logs the drops', async () => {
    const { channel, events, send, supersede } = harness()
    const { stale, current } = await supersede()
    for (const event of ['relayInitialize', 'relayKept', 'relayPending', 'relayData']) {
      send(event, { seq: 7, line: '{"stale":true}', attachmentId: stale })
    }
    send('relayData', { seq: 7, line: '{"current":true}', attachmentId: current })

    expect(events).toEqual(['relayData:7'])
    expect(channel.linePieces.droppedFromSupersededAttach(RELAY)).toBe(4)
    expect(console.warn).toHaveBeenCalledTimes(1)
  })

  it('drops a superseded attach’s exit and ack ask; the current attach’s own are honored', async () => {
    const { events, send, supersede } = harness()
    const { stale, current } = await supersede()
    const exit = { code: 0, signal: null, stderrTail: '' }
    send('relayAckWanted', { seq: 5, attachmentId: stale })
    send('relayExit', { ...exit, attachmentId: stale })
    expect(events).toEqual([])

    send('relayAckWanted', { seq: 6, attachmentId: current })
    send('relayExit', { ...exit, attachmentId: current })
    expect(events).toEqual(['ackWanted:6', 'exit'])
  })

  it('daemon to channel over binary framing: the stale remainder is dropped, the replay joins', async () => {
    const { lines, emit, supersede } = harness()
    const { stale, current } = await supersede()
    const record = `{"x":"${'a'.repeat(1024 * 1024 + 10)}"}`
    const reader = createBinaryStreamFrameReader(emit, (error) => {
      throw error
    })
    const attachmentFor = (attachmentId: string): ProviderRelayAttachment => {
      const socket: ProviderRelayStream['socket'] = {
        write: (chunk) => reader.feed(Buffer.from(chunk)),
        once: () => socket,
        off: () => socket,
        destroyed: false,
        writableNeedDrain: false
      }
      return new ProviderRelayAttachment(
        'app',
        { socket, framing: BINARY_STREAM_FRAMING, attachmentId },
        RELAY,
        () => {}
      )
    }
    // The stalled attach's pieces, then the current attach's replay of the same record.
    await attachmentFor(stale).sendPieces('relayData', 7, record)
    await attachmentFor(current).sendPieces('relayData', 7, record)

    expect(lines).toEqual([{ seq: 7, line: record }])
  })
})
