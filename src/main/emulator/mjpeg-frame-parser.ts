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
          // The cap limits bytes retained between reads. A completing chunk can finish a larger image.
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

// serve-sim writes this envelope even with raw=1. A broken JPEG length cannot span its next part.
const SIM_FRAME_HEADER =
  /^(?:\r\n)?--frame\r\nContent-Type: image\/jpeg\r\nContent-Length: ([1-9]\d{0,7})\r\n\r\n/
const HEADER_LIMIT = 80

export class SimulatorFrameAccumulator {
  private readonly jpeg = new MjpegFrameAccumulator()
  private readonly header = Buffer.alloc(HEADER_LIMIT)
  private headerBytes = 0
  private partLength = 0
  private remaining = 0
  private raw = false

  push(chunk: Buffer): Buffer[] {
    if (this.raw) {
      return this.jpeg.push(chunk)
    }
    const frames: Buffer[] = []
    while (chunk.length > 0) {
      if (this.remaining === 0) {
        const used = this.headerBytes + chunk.copy(this.header, this.headerBytes)
        const probe = this.header.subarray(0, used)
        const match = SIM_FRAME_HEADER.exec(probe.toString('latin1'))
        if (!match && probe.length < HEADER_LIMIT && !probe.includes(0xff)) {
          this.headerBytes = used
          break
        }
        if (!match) {
          // Older helpers and raw streams may not carry a part length.
          this.headerBytes = 0
          this.raw = true
          return frames.concat(this.jpeg.push(chunk))
        }
        chunk = chunk.subarray(match[0].length - this.headerBytes)
        this.headerBytes = 0
        this.partLength = Number(match[1])
        this.remaining = this.partLength
      }
      const bytes = chunk.subarray(0, this.remaining)
      chunk = chunk.subarray(bytes.length)
      this.remaining -= bytes.length
      const candidates = this.jpeg.push(bytes)
      if (this.remaining === 0) {
        if (candidates.length === 1 && candidates[0].length === this.partLength) {
          frames.push(candidates[0])
        }
        this.jpeg.reset()
      }
    }
    return frames
  }

  reset(): void {
    this.jpeg.reset()
    this.headerBytes = 0
    this.remaining = 0
    this.raw = false
  }
}
