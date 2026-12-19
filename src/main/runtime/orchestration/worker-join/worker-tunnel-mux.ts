import { Duplex } from 'node:stream'

/**
 * Many byte streams over one tunnel socket. The coordinator opens a stream per connection its
 * paired-host client would have dialed; the worker pipes each to its own loopback serve port, so
 * the E2EE pairing runs end to end inside the stream and the tunnel adds reach, not trust.
 * Frame: [type u8][stream id u32 BE][payload].
 */
const OPEN = 1
const DATA = 2
const END = 3
const RESET = 4
const HEADER_BYTES = 5
/** A stream whose reader stalls this far behind is reset rather than buffered without bound. */
const MAX_UNREAD_BYTES = 64 * 1024 * 1024
const MAX_STREAMS = 256

export type TunnelSend = (frame: Buffer, done: (error?: Error) => void) => void

export function encodeTunnelFrame(type: number, streamId: number, payload?: Buffer): Buffer {
  const frame = Buffer.allocUnsafe(HEADER_BYTES + (payload?.length ?? 0))
  frame.writeUInt8(type, 0)
  frame.writeUInt32BE(streamId, 1)
  payload?.copy(frame, HEADER_BYTES)
  return frame
}

export function decodeTunnelFrame(
  frame: Buffer
): { type: number; streamId: number; payload: Buffer } | null {
  if (frame.length < HEADER_BYTES) {
    return null
  }
  const type = frame.readUInt8(0)
  if (type < OPEN || type > RESET) {
    return null
  }
  return { type, streamId: frame.readUInt32BE(1), payload: frame.subarray(HEADER_BYTES) }
}

/** One tunnelled connection; looks enough like a net.Socket for http and ws clients. */
export class TunnelStream extends Duplex {
  readonly remoteAddress = '127.0.0.1'
  private unread = 0
  private remoteEnded = false

  constructor(
    readonly streamId: number,
    private readonly mux: TunnelMux
  ) {
    super({ allowHalfOpen: false })
  }

  override _read(): void {
    this.unread = 0
  }

  override _write(
    chunk: Buffer,
    _encoding: BufferEncoding,
    done: (error?: Error | null) => void
  ): void {
    this.mux.sendFrame(DATA, this.streamId, chunk, done)
  }

  override _final(done: (error?: Error | null) => void): void {
    this.mux.sendFrame(END, this.streamId, undefined, done)
  }

  override _destroy(error: Error | null, done: (error?: Error | null) => void): void {
    this.mux.forget(this.streamId, !this.remoteEnded || error !== null)
    done(error)
  }

  deliver(payload: Buffer): void {
    this.unread += payload.length
    if (this.unread > MAX_UNREAD_BYTES) {
      this.destroy(new Error('Tunnel stream reader stalled'))
      return
    }
    this.push(payload)
  }

  remoteEnd(): void {
    this.remoteEnded = true
    this.push(null)
  }

  setTimeout(): this {
    return this
  }
  setNoDelay(): this {
    return this
  }
  setKeepAlive(): this {
    return this
  }
  ref(): this {
    return this
  }
  unref(): this {
    return this
  }
}

export class TunnelMux {
  private readonly streams = new Map<number, TunnelStream>()
  private nextId = 1
  private closed = false

  constructor(
    private readonly send: TunnelSend,
    /** Worker side: a stream the coordinator opened. Absent on the coordinator, which refuses OPEN. */
    private readonly onOpen?: (stream: TunnelStream) => void
  ) {}

  get size(): number {
    return this.streams.size
  }

  openStream(): TunnelStream {
    if (this.closed) {
      throw Object.assign(new Error('Worker tunnel is closed'), { code: 'ECONNREFUSED' })
    }
    if (this.streams.size >= MAX_STREAMS) {
      throw Object.assign(new Error('Worker tunnel has too many streams'), { code: 'EMFILE' })
    }
    const stream = new TunnelStream(this.nextId++, this)
    this.streams.set(stream.streamId, stream)
    this.sendFrame(OPEN, stream.streamId, undefined, () => {})
    return stream
  }

  receive(frame: Buffer): void {
    const decoded = decodeTunnelFrame(frame)
    if (!decoded || this.closed) {
      return
    }
    const { type, streamId, payload } = decoded
    if (type === OPEN) {
      this.acceptOpen(streamId)
      return
    }
    const stream = this.streams.get(streamId)
    if (!stream) {
      if (type !== RESET) {
        this.sendFrame(RESET, streamId, undefined, () => {})
      }
      return
    }
    if (type === DATA) {
      stream.deliver(payload)
    } else if (type === END) {
      stream.remoteEnd()
    } else {
      this.streams.delete(streamId)
      stream.destroy(new Error('Tunnel stream reset by peer'))
    }
  }

  /** The socket went away: every stream fails like a dropped TCP connection. */
  close(): void {
    this.closed = true
    for (const stream of this.streams.values()) {
      stream.destroy(Object.assign(new Error('Worker tunnel closed'), { code: 'ECONNRESET' }))
    }
    this.streams.clear()
  }

  sendFrame(
    type: number,
    streamId: number,
    payload: Buffer | undefined,
    done: (error?: Error) => void
  ): void {
    if (this.closed) {
      done(new Error('Worker tunnel closed'))
      return
    }
    this.send(encodeTunnelFrame(type, streamId, payload), done)
  }

  forget(streamId: number, reset: boolean): void {
    if (this.streams.delete(streamId) && reset && !this.closed) {
      this.sendFrame(RESET, streamId, undefined, () => {})
    }
  }

  private acceptOpen(streamId: number): void {
    if (!this.onOpen || this.streams.has(streamId) || this.streams.size >= MAX_STREAMS) {
      this.sendFrame(RESET, streamId, undefined, () => {})
      return
    }
    const stream = new TunnelStream(streamId, this)
    this.streams.set(streamId, stream)
    this.onOpen(stream)
  }
}
