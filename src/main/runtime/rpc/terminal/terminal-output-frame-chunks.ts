import {
  TerminalStreamOpcode,
  encodeTerminalStreamJson,
  encodeTerminalStreamText
} from '../../../../shared/terminal/stream/terminal-stream-protocol'
import { TERMINAL_STREAM_CHUNK_BYTES } from '../../../../shared/terminal/stream/terminal-multiplex-flow-control'
import { terminalStreamByteLength } from './terminal-stream-byte-length'

export type TerminalOutputMeta = {
  seq?: number
  rawLength?: number
  transformed?: boolean
  cwd?: string
}

export type TerminalOutputFrameChunk = {
  bytes: Uint8Array<ArrayBufferLike>
  displayLength: number
  seq?: number
  opcode?: TerminalStreamOpcode
  replayedQuery?: { seq: number; data: string }
  replayedEscapeTail?: true
}

/** `span` only for subscribers that decode OutputSpan (the multiplex); `text` is the opcode-1 encoding every client reads. */
export type TerminalOutputFrameEncoding = 'span' | 'text'

export const TERMINAL_STREAM_BYTE_PROBE_CODE_UNITS = 8 * 1024
const MAX_UTF8_BYTES_PER_CODE_UNIT = 3

export function exceedsTerminalStreamChunkBytes(data: string): boolean {
  if (data.length > TERMINAL_STREAM_CHUNK_BYTES) {
    return true
  }
  if (data.length * MAX_UTF8_BYTES_PER_CODE_UNIT <= TERMINAL_STREAM_CHUNK_BYTES) {
    return false
  }
  let byteLength = 0
  for (let start = 0; start < data.length;) {
    let end = Math.min(start + TERMINAL_STREAM_BYTE_PROBE_CODE_UNITS, data.length)
    const high = data.charCodeAt(end - 1)
    const low = data.charCodeAt(end)
    if (end < data.length && high >= 0xd800 && high <= 0xdbff && low >= 0xdc00 && low <= 0xdfff) {
      end -= 1
    }
    byteLength += terminalStreamByteLength(data.slice(start, end))
    if (byteLength > TERMINAL_STREAM_CHUNK_BYTES) {
      return true
    }
    start = end
  }
  return false
}

/** UTF-8 lengths are additive across complete code points. Only measure the uncounted suffix. */
function terminalOutputFrameEnd(data: string, start: number): number {
  let limit = Math.min(start + TERMINAL_STREAM_CHUNK_BYTES, data.length)
  let end = start
  let remaining = TERMINAL_STREAM_CHUNK_BYTES
  let probe = limit
  while (end < limit && remaining > 0) {
    // A probe between surrogates must include the whole pair or neither half.
    const next =
      (data.charCodeAt(probe - 1) & 0xfc00) === 0xd800 &&
      (data.charCodeAt(probe) & 0xfc00) === 0xdc00
        ? probe + 1
        : probe
    const size = Buffer.byteLength(data.slice(end, next), 'utf8')
    // Always emit at least one whole code point, even for a smaller future cap.
    if (size <= remaining || (end === start && probe === start + 1)) {
      end = next
      remaining -= size
    } else {
      limit = probe - 1
    }
    probe = end + Math.ceil((limit - end) / 2)
  }
  return end
}

export function* iterateTerminalOutputFrameChunks(
  data: string,
  meta: TerminalOutputMeta | undefined,
  encoding: TerminalOutputFrameEncoding
): Generator<TerminalOutputFrameChunk> {
  const rawLength = meta?.rawLength ?? data.length
  const isSpan = meta?.transformed === true || rawLength !== data.length
  if (isSpan && encoding === 'span') {
    yield {
      opcode: TerminalStreamOpcode.OutputSpan,
      bytes: encodeTerminalStreamJson({ data, rawLength, transformed: true }),
      displayLength: data.length,
      seq: meta?.seq
    }
    return
  }
  if (isSpan && !data) {
    // Why: a fully stripped span has no text, and a text frame has no field for its raw length.
    return
  }
  if (!exceedsTerminalStreamChunkBytes(data)) {
    yield {
      bytes: encodeTerminalStreamText(data),
      displayLength: data.length,
      seq: meta?.seq
    }
    return
  }
  const canPreserveChunkSeq = typeof meta?.seq === 'number' && !isSpan
  // A span sent as text: chunk offsets can't map back to its raw sequence.
  const shouldDelayFinalSeq = !canPreserveChunkSeq && typeof meta?.seq === 'number'
  const startSeq = canPreserveChunkSeq ? meta.seq! - rawLength : undefined
  let offset = 0
  while (offset < data.length) {
    const end = terminalOutputFrameEnd(data, offset)
    const bytes = encodeTerminalStreamText(data.slice(offset, end))
    const displayLength = end - offset
    if (shouldDelayFinalSeq) {
      yield end === data.length ? { bytes, displayLength, seq: meta.seq } : { bytes, displayLength }
    } else {
      yield {
        bytes,
        displayLength,
        seq: canPreserveChunkSeq ? startSeq! + offset + displayLength : undefined
      }
    }
    offset = end
  }
}
