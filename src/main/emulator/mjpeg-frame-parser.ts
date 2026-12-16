const JPEG_END = Buffer.from([0xff, 0xd9])
const DEFAULT_MAX_PENDING_BYTES = 2 * 1024 * 1024

export type MjpegFrameParseResult = {
  frames: Buffer<ArrayBufferLike>[]
  pending: Buffer<ArrayBufferLike>
}

function trimPendingBuffer(
  buffer: Buffer<ArrayBufferLike>,
  maxBytes: number
): Buffer<ArrayBufferLike> {
  if (buffer.length <= maxBytes) {
    return Buffer.from(buffer)
  }
  return Buffer.from(buffer.subarray(buffer.length - maxBytes))
}

export function extractJpegFrames(
  pending: Buffer<ArrayBufferLike>,
  chunk: Buffer<ArrayBufferLike>,
  maxPendingBytes = DEFAULT_MAX_PENDING_BYTES
): MjpegFrameParseResult {
  // Reuse the input when possible: frames are consumed synchronously and retained pending bytes are copied.
  const bytes = pending.length > 0 ? Buffer.concat([pending, chunk]) : chunk
  const frames: Buffer[] = []
  let frameStart = -1
  let offset = 0
  while (offset < bytes.length) {
    const marker = bytes.indexOf(0xff, offset)
    if (marker === -1 || marker + 1 >= bytes.length) {
      break
    }
    const code = bytes[marker + 1]
    if (code === 0xff) {
      offset = marker + 1
      continue
    }
    offset = marker + 2
    if (code === 0xd8) {
      frameStart = marker
      continue
    }
    if (frameStart === -1) {
      continue
    }
    if (code === 0xd9) {
      frames.push(bytes.subarray(frameStart, offset))
      frameStart = -1
      continue
    }
    // Byte stuffing, TEM and restart markers have no length field.
    if (code === 0 || code === 1 || (code >= 0xd0 && code <= 0xd7)) {
      continue
    }
    if (offset + 2 > bytes.length) {
      break
    }
    // Length includes its own two bytes. Marker-like bytes inside the payload are data.
    const length = bytes.readUInt16BE(offset)
    if (length < 2) {
      frameStart = -1
      continue
    }
    offset += length
  }
  if (frameStart !== -1) {
    return { frames, pending: trimPendingBuffer(bytes.subarray(frameStart), maxPendingBytes) }
  }
  return { frames, pending: bytes.at(-1) === 0xff ? Buffer.from([0xff]) : Buffer.alloc(0) }
}

// Why: a frame spans many socket chunks; re-joining the growing tail on every chunk is
// quadratic in chunks per frame, so hold chunks until one could complete the frame.
export class MjpegFrameAccumulator {
  private parts: Buffer<ArrayBufferLike>[] = []
  private bytes = 0

  constructor(private readonly maxPendingBytes = DEFAULT_MAX_PENDING_BYTES) {}

  push(chunk: Buffer<ArrayBufferLike>): Buffer<ArrayBufferLike>[] {
    if (chunk.length === 0) {
      return []
    }
    const head = this.parts[0]
    if (
      head?.[0] === 0xff &&
      head[1] === 0xd8 &&
      !(this.parts.at(-1)?.at(-1) === 0xff && chunk[0] === 0xd9) &&
      !chunk.includes(JPEG_END) &&
      this.bytes + chunk.length <= this.maxPendingBytes
    ) {
      // Copied like extractJpegFrames' pending, so no caller chunk memory is retained.
      this.parts.push(Buffer.from(chunk))
      this.bytes += chunk.length
      return []
    }
    // Join the completed input once, including the chunk that may contain its final marker.
    const input = this.bytes
      ? Buffer.concat([...this.parts, chunk], this.bytes + chunk.length)
      : chunk
    const result = extractJpegFrames(Buffer.alloc(0), input, this.maxPendingBytes)
    this.parts = result.pending.length > 0 ? [result.pending] : []
    this.bytes = result.pending.length
    return result.frames
  }

  reset(): void {
    this.parts = []
    this.bytes = 0
  }
}
