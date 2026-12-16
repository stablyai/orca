const DEFAULT_MAX_PENDING_BYTES = 2 * 1024 * 1024
const EMPTY = Buffer.alloc(0)

export type MjpegFrameParseResult = {
  frames: Buffer<ArrayBufferLike>[]
  pending: Buffer<ArrayBufferLike>
}

export function extractJpegFrames(
  pending: Buffer<ArrayBufferLike>,
  chunk: Buffer<ArrayBufferLike>,
  maxPendingBytes = DEFAULT_MAX_PENDING_BYTES
): MjpegFrameParseResult {
  const stream = new MjpegFrameAccumulator(maxPendingBytes)
  const frames = stream.push(pending.length ? Buffer.concat([pending, chunk]) : chunk)
  return { frames, pending: stream.pendingBytes() }
}

export class MjpegFrameAccumulator {
  private frame = EMPTY
  private size = 0
  private discarding = false
  private markerPrefix = EMPTY
  private payloadRemaining = 0

  constructor(private readonly maxPendingBytes = DEFAULT_MAX_PENDING_BYTES) {}

  push(chunk: Buffer<ArrayBufferLike>): Buffer<ArrayBufferLike>[] {
    if (chunk.length === 0) {
      return []
    }
    // Only a split marker and its two-byte length can need a second look.
    const bytes = this.markerPrefix.length ? Buffer.concat([this.markerPrefix, chunk]) : chunk
    this.markerPrefix = EMPTY
    const frames: Buffer[] = []
    let frameStart = this.size || this.discarding ? 0 : -1
    let offset = this.payloadRemaining
    while (offset < bytes.length) {
      const marker = bytes.indexOf(0xff, offset)
      if (marker === -1) {
        break
      }
      if (marker + 1 === bytes.length) {
        this.markerPrefix = Buffer.from(bytes.subarray(marker))
        break
      }
      const code = bytes[marker + 1]
      if (code === 0xff) {
        offset = marker + 1
        continue
      }
      offset = marker + 2
      if (code === 0xd8) {
        this.clearFrame()
        frameStart = marker
        continue
      }
      if (frameStart === -1) {
        continue
      }
      if (code === 0xd9) {
        if (!this.discarding) {
          const tail = bytes.subarray(frameStart, offset)
          frames.push(this.size ? Buffer.concat([this.frame.subarray(0, this.size), tail]) : tail)
        }
        this.clearFrame()
        frameStart = -1
        continue
      }
      // Byte stuffing, TEM and restart markers have no length field.
      if (code === 0 || code === 1 || (code >= 0xd0 && code <= 0xd7)) {
        continue
      }
      if (offset + 2 > bytes.length) {
        this.markerPrefix = Buffer.from(bytes.subarray(marker))
        break
      }
      // Length includes its own two bytes. Marker-like bytes inside the payload are data.
      const length = bytes.readUInt16BE(offset)
      if (length < 2) {
        this.clearFrame()
        frameStart = -1
        continue
      }
      offset += length
    }
    this.payloadRemaining = Math.max(0, offset - bytes.length)
    if (frameStart !== -1 && !this.discarding) {
      this.retain(bytes.subarray(frameStart, bytes.length - this.markerPrefix.length))
    }
    return frames
  }

  pendingBytes(): Buffer {
    if (this.discarding || this.markerPrefix.length > this.maxPendingBytes) {
      return EMPTY
    }
    return Buffer.concat([this.frame.subarray(0, this.size), this.markerPrefix])
  }

  reset(): void {
    this.clearFrame()
    this.markerPrefix = EMPTY
    this.payloadRemaining = 0
  }

  private clearFrame(): void {
    this.frame = EMPTY
    this.size = 0
    this.discarding = false
  }

  private retain(part: Buffer): void {
    const size = this.size + part.length
    if (size + this.markerPrefix.length > this.maxPendingBytes) {
      // Keep scanning the outer frame so an embedded JPEG cannot become a new frame.
      this.clearFrame()
      this.discarding = true
      return
    }
    // Grow geometrically so tiny chunks cannot force a copy of the entire prefix on every push.
    if (size > this.frame.length) {
      const capacity = Math.min(this.maxPendingBytes, Math.max(size, this.frame.length * 2))
      const next = Buffer.allocUnsafe(capacity)
      this.frame.copy(next, 0, 0, this.size)
      this.frame = next
    }
    part.copy(this.frame, this.size)
    this.size = size
  }
}
