import {
  TerminalStreamOpcode,
  encodeTerminalStreamJson,
  encodeTerminalStreamText
} from '#shared/terminal/stream/terminal-stream-protocol'
import { TERMINAL_STREAM_CHUNK_BYTES } from '#shared/terminal/stream/terminal-multiplex-flow-control'

export type TerminalOutputMeta = {
  seq?: number
  rawLength?: number
  transformed?: boolean
  filteredReplay?: 'start' | 'continuation'
  cwd?: string
}

export type TerminalOutputFrameChunk = {
  bytes: Uint8Array<ArrayBufferLike>
  displayLength: number
  seq?: number
  opcode?: TerminalStreamOpcode
  replayedQuery?: { seq: number; data: string }
  replayedEscapeTail?: true
  /** What output that an image replaced still says: signals or a query. No newer image shows it either. */
  isStandIn?: true
  /** The front of this block went out as signals; the frame holds it for the app's text detectors. */
  isCutBehindImage?: true
}

/** `span` only for subscribers that decode OutputSpan (the multiplex); `text` is the opcode-1 encoding every client reads. */
export type TerminalOutputFrameEncoding = 'span' | 'text'

/** Text the server puts in the stream itself. The app's text detectors read the replaced output instead of it. */
export function standInOutputFrame(data: string, coveredOutput = ''): TerminalOutputFrameChunk {
  return {
    opcode: TerminalStreamOpcode.OutputSpan,
    bytes: encodeTerminalStreamJson({
      data,
      rawLength: data.length,
      transformed: true,
      coveredOutput
    }),
    displayLength: data.length
  }
}

/** The rest of a block whose front an image shows. The app's text detectors read both, as the one block that it was. */
export function cutOutputFrame(
  data: string,
  coveredOutput: string,
  seq: number
): TerminalOutputFrameChunk {
  return { ...standInOutputFrame(data, coveredOutput), seq, isCutBehindImage: true }
}

const MAX_UTF8_BYTES_PER_CODE_UNIT = 3

// Even a lone surrogate takes at most three bytes as UTF-8.
export function fitsTerminalOutputFrameByLength(units: number): boolean {
  return units * MAX_UTF8_BYTES_PER_CODE_UNIT <= TERMINAL_STREAM_CHUNK_BYTES
}

function terminalOutputFrameText(data: string, start: number): string {
  const text = data.slice(start, start + TERMINAL_STREAM_CHUNK_BYTES)
  // A cut surrogate pair cannot fit: the slice already has the maximum number of units.
  if (fitsTerminalOutputFrameByLength(text.length)) {
    return text
  }
  const byteLength = Buffer.byteLength(text, 'utf8')
  if (byteLength <= TERMINAL_STREAM_CHUNK_BYTES) {
    return text
  }
  if (byteLength === text.length * MAX_UTF8_BYTES_PER_CODE_UNIT) {
    return text.slice(0, Math.floor(TERMINAL_STREAM_CHUNK_BYTES / MAX_UTF8_BYTES_PER_CODE_UNIT))
  }
  // The full slice overflowed. Only measure the uncounted suffix at each probe.
  let limit = start + text.length - 1
  let end = start
  let remaining = TERMINAL_STREAM_CHUNK_BYTES
  // Estimate the first cut from the measured bytes, then bisect if the widths vary.
  let probe = start + Math.floor((remaining * text.length) / byteLength)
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
  return data.slice(start, end)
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
  const first = terminalOutputFrameText(data, 0)
  if (first.length === data.length) {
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
    const text = offset === 0 ? first : terminalOutputFrameText(data, offset)
    const bytes = encodeTerminalStreamText(text)
    const displayLength = text.length
    const end = offset + displayLength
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
