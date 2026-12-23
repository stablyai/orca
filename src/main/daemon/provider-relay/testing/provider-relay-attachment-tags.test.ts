// STA-19116: each line piece names the attach it belongs to, so a client can drop a superseded
// attach's stray remainder. An attach without an ID (an older app) gets exactly the frames it
// always did.
import { describe, expect, it } from 'vitest'
import type { DaemonEvent } from '../../protocol/daemon-stream-events'
import { jsonProperty } from '../../../../shared/json-stream/json-value-property'
import {
  BINARY_STREAM_FRAMING,
  createBinaryStreamFrameReader,
  type DaemonStreamFraming
} from '../../transport/framing/daemon-stream-binary-framing'
import {
  ProviderRelayAttachment,
  relayAttachmentTag,
  type ProviderRelayStream
} from '../provider-relay-attachment'
import { readRelayFlowAttachOptions } from '../relay-delivery-window'

// Longer than one piece (1 MiB of chars), so the record goes as two pieces.
const LONG_LINE = `{"x":"${'a'.repeat(1024 * 1024 + 10)}"}`

function capture(
  framing?: DaemonStreamFraming,
  attachmentId?: string
): {
  stream: ProviderRelayStream
  payloads: () => Record<string, unknown>[]
} {
  const writes: (string | Uint8Array)[] = []
  const socket: ProviderRelayStream['socket'] = {
    write: (chunk) => writes.push(chunk),
    once: () => socket,
    off: () => socket,
    destroyed: false,
    writableNeedDrain: false
  }
  const payloads = (): Record<string, unknown>[] => {
    const events: unknown[] = []
    if (framing === BINARY_STREAM_FRAMING) {
      const reader = createBinaryStreamFrameReader(
        (event: DaemonEvent) => events.push(event),
        (error) => {
          throw error
        }
      )
      for (const chunk of writes) {
        reader.feed(Buffer.from(chunk))
      }
    } else {
      for (const chunk of writes) {
        for (const line of String(chunk).split('\n').filter(Boolean)) {
          events.push(JSON.parse(line))
        }
      }
    }
    return events.map((event) => {
      const payload: unknown = jsonProperty(event, 'payload')
      const entries = typeof payload === 'object' && payload !== null ? Object.entries(payload) : []
      const rest = Object.fromEntries(entries.filter(([key]) => key !== 'line'))
      const line: unknown = jsonProperty(payload, 'line')
      return { ...rest, chars: typeof line === 'string' ? line.length : null }
    })
  }
  return {
    stream: { socket, ...(framing ? { framing } : {}), ...(attachmentId ? { attachmentId } : {}) },
    payloads
  }
}

describe('relay line pieces name their attach', () => {
  for (const framing of [undefined, BINARY_STREAM_FRAMING] as const) {
    const label = framing ?? 'ndjson'

    it(`stamps the attach ID on every piece (${label})`, async () => {
      const { stream, payloads } = capture(framing, 'attach-2')
      const attachment = new ProviderRelayAttachment('app', stream, 'r-1', () => {})
      expect(await attachment.sendPieces('relayData', 7, LONG_LINE)).toBe(true)
      attachment.sendLine('relayData', { seq: 8, line: '{"y":1}' })

      expect(payloads()).toEqual([
        { seq: 7, more: true, attachmentId: 'attach-2', chars: 1024 * 1024 },
        { seq: 7, attachmentId: 'attach-2', chars: LONG_LINE.length - 1024 * 1024 },
        { seq: 8, attachmentId: 'attach-2', chars: 7 }
      ])
    })

    it(`sends an older app's untagged attach exactly the frames it always got (${label})`, async () => {
      const { stream, payloads } = capture(framing)
      const attachment = new ProviderRelayAttachment('app', stream, 'r-1', () => {})
      expect(await attachment.sendPieces('relayData', 7, LONG_LINE)).toBe(true)

      expect(payloads()).toEqual([
        { seq: 7, more: true, chars: 1024 * 1024 },
        { seq: 7, chars: LONG_LINE.length - 1024 * 1024 }
      ])
    })
  }

  it('stamps the attach ID on its ack asks and exit too', () => {
    const { stream, payloads } = capture(undefined, 'attach-2')
    const attachment = new ProviderRelayAttachment('app', stream, 'r-1', () => {})
    attachment.askForAck(4)
    attachment.send({ type: 'event', event: 'relayExit', sessionId: 'r-1', payload: { code: 0 } })
    expect(payloads()).toEqual([
      { seq: 4, attachmentId: 'attach-2', chars: null },
      { code: 0, attachmentId: 'attach-2', chars: null }
    ])
  })

  it('tags only for a well-formed ID; a malformed one is refused, as a flow-controlled attach’s is', () => {
    expect(relayAttachmentTag('attach-1')).toEqual({ attachmentId: 'attach-1' })
    expect(relayAttachmentTag(undefined)).toEqual({})
    expect(relayAttachmentTag('')).toBeNull()
    expect(relayAttachmentTag(42)).toBeNull()
    expect(relayAttachmentTag('a'.repeat(129))).toBeNull()
    expect(() => readRelayFlowAttachOptions('', 1024, true)).toThrow('Invalid relay attachment id')
  })

  it('never flow-controls a plain tagged attach: only initial credit opts in', () => {
    expect(readRelayFlowAttachOptions('attach-1', undefined, true)).toBeUndefined()
    expect(readRelayFlowAttachOptions('attach-1', undefined, false)).toBeUndefined()
    expect(readRelayFlowAttachOptions(undefined, undefined, false)).toBeUndefined()
    expect(readRelayFlowAttachOptions('attach-1', 1024, true)).toEqual({
      attachmentId: 'attach-1',
      initialCreditBytes: 1024
    })
    expect(() => readRelayFlowAttachOptions(undefined, 1024, true)).toThrow(
      'Invalid relay attachment id'
    )
    expect(() => readRelayFlowAttachOptions('attach-1', 1024, false)).toThrow(
      'Relay flow control unsupported'
    )
  })
})
