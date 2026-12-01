import { jsonProperty } from '../../../shared/json-stream/json-value-property'

const NEWLINE = 0x0a
/** As much of a cut line as the agent's own reader keeps of one it drops. */
const CUT_LINE_HEAD_BYTES = 64 * 1024
/** The stand-in's field: the cut line's size and its head. */
const CUT_LINE_FIELD = 'orcaRelayOversized'
const LEADING_TYPE = /^\s*\{"type":"([a-z_]+)"(?=[,}])/

/** A line past the agent's own reader limit: what the reader holds of it goes as it crosses
 *  (`standIn` null), and a stand-in line takes its place once it ends. */
export type ProviderRelayCutLine = { standIn: Buffer | null }

/** What the app's reader makes of a stand-in: the dropped line's size and head, as its framer
 *  reports a line it drops itself. Null for any other record. */
export function readProviderRelayCutLine(
  record: unknown
): { observedBytes: number; maxLineBytes: number; prefix: string } | null {
  const cut = jsonProperty(record, CUT_LINE_FIELD)
  const bytes = jsonProperty(cut, 'bytes')
  const limit = jsonProperty(cut, 'limit')
  const prefix = jsonProperty(cut, 'prefix')
  return typeof bytes === 'number' && typeof limit === 'number' && typeof prefix === 'string'
    ? { observedBytes: bytes, maxLineBytes: limit, prefix }
    : null
}

/**
 * Splits agent stdout before the line reader: a line past `max` bytes (the agent's own reader
 * would drop it) stops reaching the reader there, the rest of it is discarded up to its newline,
 * and a short stand-in takes its place. The stand-in keeps the line's leading `type`, so work
 * markers still see a turn end, and its head, so the app drops it as its own reader would.
 */
export class ProviderRelayLineCap {
  private bytes = 0
  private skipping = false
  private head: Buffer[] = []
  private headBytes = 0

  constructor(private readonly max: number) {}

  split(chunk: Buffer): (Buffer | ProviderRelayCutLine)[] {
    const out: (Buffer | ProviderRelayCutLine)[] = []
    let from = 0
    let at = 0
    for (;;) {
      const newline = chunk.indexOf(NEWLINE, at)
      const end = newline === -1 ? chunk.length : newline
      if (!this.skipping) {
        this.keepHead(chunk.subarray(at, end))
        if (this.bytes + end - at > this.max) {
          // The reader has this line's start: it lets that go now, not when the line ends.
          if (at > from) {
            out.push(chunk.subarray(from, at))
          }
          out.push({ standIn: null })
          this.skipping = true
        }
      }
      this.bytes += end - at
      if (newline === -1) {
        if (!this.skipping && chunk.length > from) {
          out.push(from === 0 ? chunk : chunk.subarray(from))
        }
        return out
      }
      if (this.skipping) {
        out.push(this.cut())
        from = newline + 1
      }
      this.reset()
      at = newline + 1
    }
  }

  /** Stdout ended inside a cut line: its stand-in, so the reader never delivers its start. */
  finish(): ProviderRelayCutLine | null {
    const cut = this.skipping ? this.cut() : null
    this.reset()
    return cut
  }

  private keepHead(piece: Buffer): void {
    if (this.headBytes < CUT_LINE_HEAD_BYTES && piece.length > 0) {
      const kept = piece.subarray(0, CUT_LINE_HEAD_BYTES - this.headBytes)
      this.head.push(kept)
      this.headBytes += kept.length
    }
  }

  private cut(): ProviderRelayCutLine {
    const prefix = Buffer.concat(this.head).toString('utf8')
    const type = LEADING_TYPE.exec(prefix)?.[1]
    const standIn = {
      ...(type ? { type } : {}),
      [CUT_LINE_FIELD]: { bytes: this.bytes, limit: this.max, prefix }
    }
    return { standIn: Buffer.from(JSON.stringify(standIn)) }
  }

  private reset(): void {
    this.bytes = 0
    this.skipping = false
    this.head = []
    this.headBytes = 0
  }
}
