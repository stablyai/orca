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
    stream: { socket, ...(framing ? { framing } : {}), ...relayAttachmentTag(attachmentId) },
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

  it('honors only a short string ID; anything else attaches untagged, as an older daemon would', () => {
    expect(relayAttachmentTag('attach-1')).toEqual({ attachmentId: 'attach-1' })
    expect(relayAttachmentTag(undefined)).toEqual({})
    expect(relayAttachmentTag('')).toEqual({})
    expect(relayAttachmentTag(42)).toEqual({})
    expect(relayAttachmentTag('a'.repeat(129))).toEqual({})
  })
})
