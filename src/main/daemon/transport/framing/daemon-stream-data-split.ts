import { resolveSynchronizedOutputSafeSplit } from '#shared/terminal/protocol/escape/terminal-synchronized-output-scan'
import {
  BINARY_STREAM_FRAMING,
  binaryStreamDataFrameOverheadBytes,
  encodeBinaryStreamDataFrame,
  encodeBinaryStreamEventFrame,
  type DaemonStreamFraming,
  type StreamDataPayloadMeta
} from './daemon-stream-binary-framing'
import { encodeNdjson } from '#shared/json-stream/main-process-ndjson-framer'

export type StreamWriteChunk = string | Buffer

export function encodeStreamDataEvent(
  sessionId: string,
  data: string,
  rawLength?: number,
  seq?: number,
  transformed?: boolean,
  consumedColorQuery?: true
): string {
  return encodeNdjson({
    type: 'event',
    event: 'data',
    sessionId,
    payload: {
      data,
      seq,
      rawLength,
      sequenceChars: rawLength,
      transformed: transformed ? true : undefined,
      consumedColorQuery
    }
  })
}

function streamDataEventLineBytes(sessionId: string, data: string, rawLength?: number): number {
  return Buffer.byteLength(encodeStreamDataEvent(sessionId, data, rawLength), 'utf8')
}

function isHighSurrogate(value: number): boolean {
  return value >= 0xd800 && value <= 0xdbff
}

function isLowSurrogate(value: number): boolean {
  return value >= 0xdc00 && value <= 0xdfff
}

/** Align synchronized-output frames before clamping surrogates so held tails cannot strand the closing DEC 2026 marker. */
export function clampToSafeBulkWriteSplitIndex(value: string, end: number): number {
  // A surrogate clamp can return zero; force progress to prevent an infinite drain loop.
  return Math.max(
    1,
    clampToSafeSplitIndex(value, 0, resolveSynchronizedOutputSafeSplit(value, end))
  )
}

export function clampToSafeSplitIndex(value: string, start: number, end: number): number {
  if (end <= start || end >= value.length) {
    return end
  }
  const prev = value.charCodeAt(end - 1)
  const next = value.charCodeAt(end)
  return isHighSurrogate(prev) && isLowSurrogate(next) ? end - 1 : end
}

function nextSafeSplitIndex(value: string, start: number): number {
  const next = Math.min(value.length, start + 1)
  if (
    next < value.length &&
    isHighSurrogate(value.charCodeAt(start)) &&
    isLowSurrogate(value.charCodeAt(next))
  ) {
    return next + 1
  }
  return next
}

function splitStreamDataForNdjson(
  sessionId: string,
  data: string,
  maxLineBytes: number,
  sequenceChars?: number
): string[] {
  if (streamDataEventLineBytes(sessionId, data, sequenceChars) <= maxLineBytes) {
    return [data]
  }

  return splitOversizedStreamDataForNdjson(sessionId, data, maxLineBytes, sequenceChars)
}

function splitOversizedStreamDataForNdjson(
  sessionId: string,
  data: string,
  maxLineBytes: number,
  sequenceChars?: number
): string[] {
  const chunks: string[] = []
  let start = 0
  while (start < data.length) {
    let low = start + 1
    let high = data.length
    let best = start

    while (low <= high) {
      const rawMid = Math.floor((low + high) / 2)
      const mid = clampToSafeSplitIndex(data, start, rawMid)
      if (mid <= start) {
        low = rawMid + 1
        continue
      }

      if (
        streamDataEventLineBytes(sessionId, data.slice(start, mid), sequenceChars) <= maxLineBytes
      ) {
        best = mid
        low = rawMid + 1
      } else {
        high = rawMid - 1
      }
    }

    const end = best > start ? best : nextSafeSplitIndex(data, start)
    chunks.push(data.slice(start, end))
    start = end
  }

  return chunks
}

function dataPayloadMeta(
  rawLength: number | undefined,
  seq: number | undefined,
  transformed: boolean,
  consumedColorQuery?: true
): StreamDataPayloadMeta {
  return {
    seq,
    rawLength,
    sequenceChars: rawLength,
    transformed: transformed ? true : undefined,
    consumedColorQuery
  }
}

// Budget at most three UTF-8 bytes per UTF-16 unit, retaining the NDJSON sequence rules.
// oxlint-disable-next-line max-params -- positional stream frame writers share one ABI across both transports.
function writeBinaryStreamDataEvents(
  streamSocket: { write(data: StreamWriteChunk): void },
  sessionId: string,
  data: string,
  maxFrameBytes: number,
  rawLength: number,
  seq: number | undefined,
  transformed: boolean,
  consumedColorQuery?: true
): void {
  const explicitRawLength = rawLength === data.length ? undefined : rawLength
  if (transformed) {
    streamSocket.write(
      encodeBinaryStreamDataFrame(
        sessionId,
        data,
        dataPayloadMeta(rawLength, seq, true, consumedColorQuery)
      )
    )
    return
  }
  const carriesMetadata = explicitRawLength !== undefined || seq !== undefined
  const whole = encodeBinaryStreamDataFrame(
    sessionId,
    data,
    dataPayloadMeta(
      explicitRawLength === 0 ? 0 : carriesMetadata ? data.length : undefined,
      seq,
      false
    ),
    maxFrameBytes
  )
  if (whole !== null) {
    streamSocket.write(whole)
    return
  }
  const worstCaseOverhead = binaryStreamDataFrameOverheadBytes(
    sessionId,
    carriesMetadata ? dataPayloadMeta(Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER, false) : {}
  )
  const dataBudgetBytes = Math.max(3, maxFrameBytes - worstCaseOverhead)
  // JSON fallback must budget escaped bytes with the existing splitter.
  const jsonChunks = data.isWellFormed()
    ? undefined
    : splitStreamDataForNdjson(sessionId, data, Math.max(1, maxFrameBytes - 96), explicitRawLength)
  const chunkChars = Math.max(1, Math.floor(dataBudgetBytes / 3))
  let chunkIndex = 0
  let start = 0
  do {
    const end = jsonChunks
      ? start + jsonChunks[chunkIndex++].length
      : Math.max(
          nextSafeSplitIndex(data, start),
          clampToSafeSplitIndex(data, start, Math.min(data.length, start + chunkChars))
        )
    const chunk = data.slice(start, end)
    start = end
    const chunkEndSeq = seq === undefined ? undefined : seq - (data.length - start)
    const chunkRawLength = explicitRawLength === 0 ? 0 : carriesMetadata ? chunk.length : undefined
    streamSocket.write(
      encodeBinaryStreamDataFrame(
        sessionId,
        chunk,
        dataPayloadMeta(chunkRawLength, chunkEndSeq, false)
      )
    )
  } while (start < data.length)
}

// oxlint-disable-next-line max-params -- positional stream frame writers share one ABI across both transports.
export function writeStreamDataEvents(
  streamSocket: { write(data: string): void },
  sessionId: string,
  data: string,
  maxLineBytes: number,
  rawLength = data.length,
  seq?: number,
  transformed = false,
  consumedColorQuery?: true
): void {
  const explicitRawLength = rawLength === data.length ? undefined : rawLength
  if (transformed) {
    streamSocket.write(
      encodeStreamDataEvent(sessionId, data, rawLength, seq, true, consumedColorQuery)
    )
    return
  }
  const carriesMetadata = explicitRawLength !== undefined || seq !== undefined
  const wholeRawLength = explicitRawLength === 0 ? 0 : carriesMetadata ? data.length : undefined
  const wholeLine = encodeStreamDataEvent(sessionId, data, wholeRawLength, seq)
  if (
    wholeLine.length * 3 <= maxLineBytes ||
    Buffer.byteLength(wholeLine, 'utf8') <= maxLineBytes
  ) {
    streamSocket.write(wholeLine)
    return
  }
  const chunks = carriesMetadata
    ? splitOversizedStreamDataForNdjson(
        sessionId,
        data,
        Math.max(1, maxLineBytes - 96),
        explicitRawLength
      )
    : splitOversizedStreamDataForNdjson(sessionId, data, maxLineBytes)
  let consumed = 0
  for (const chunk of chunks) {
    consumed += chunk.length
    const chunkEndSeq = seq === undefined ? undefined : seq - (data.length - consumed)
    const chunkRawLength = explicitRawLength === 0 ? 0 : carriesMetadata ? chunk.length : undefined
    streamSocket.write(encodeStreamDataEvent(sessionId, chunk, chunkRawLength, chunkEndSeq))
  }
}

/** Use the framing negotiated by each socket's hello. */
export type StreamFrames = {
  control(event: unknown): StreamWriteChunk
  /** A real frame ensures completion waits for preceding writes; an empty write does not. */
  noop(sessionId: string): StreamWriteChunk
  data(
    streamSocket: { write(data: StreamWriteChunk): void },
    sessionId: string,
    data: string,
    maxLineBytes: number,
    rawLength?: number,
    seq?: number,
    transformed?: boolean,
    consumedColorQuery?: true
  ): void
}

const NDJSON_STREAM_FRAMES: StreamFrames = {
  control: (event) => encodeNdjson(event),
  noop: (sessionId) => encodeStreamDataEvent(sessionId, ''),
  data: writeStreamDataEvents
}

const BINARY_STREAM_FRAMES: StreamFrames = {
  control: (event) => encodeBinaryStreamEventFrame(event),
  noop: (sessionId) => encodeBinaryStreamDataFrame(sessionId, ''),
  // oxlint-disable-next-line max-params -- positional stream frame writers share one ABI across both transports.
  data: (
    streamSocket,
    sessionId,
    data,
    maxLineBytes,
    rawLength = data.length,
    seq,
    transformed,
    consumedColorQuery
  ) =>
    writeBinaryStreamDataEvents(
      streamSocket,
      sessionId,
      data,
      maxLineBytes,
      rawLength,
      seq,
      transformed === true,
      consumedColorQuery
    )
}

export function streamFramesFor(framing: DaemonStreamFraming = 'ndjson'): StreamFrames {
  return framing === BINARY_STREAM_FRAMING ? BINARY_STREAM_FRAMES : NDJSON_STREAM_FRAMES
}
