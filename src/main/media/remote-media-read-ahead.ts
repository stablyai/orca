import { MAX_FILE_RANGE_READ_BYTES } from '../../shared/file-content/file-range-read'

// The bulk-read lane runs two calls per host.
const LEAD_CHUNKS = 2

export type RemoteMediaStream = {
  /** Fails once the stream has ended early. */
  next: () => Promise<Uint8Array>
  /** Whether any bytes arrived, so a later read may open another. */
  delivered: () => boolean
  close: () => void
}

type PendingChunk = { length: number; bytes: Promise<Uint8Array> }

/** Reads one response in order: a stream carries it, and chunk reads cover its start and any gap. */
export class RemoteMediaReadAhead {
  private chunks: PendingChunk[] = []
  private stream: { offset: number; opened: Promise<RemoteMediaStream> } | null = null
  private streams = true
  private closed = false

  constructor(
    private readonly source: {
      readChunk: (offset: number, length: number) => Promise<Uint8Array>
      openStream: (offset: number, length: number) => Promise<RemoteMediaStream>
    }
  ) {}

  async read(offset: number, length: number, end: number): Promise<Uint8Array> {
    while (!this.closed) {
      const streamFrom = offset + LEAD_CHUNKS * MAX_FILE_RANGE_READ_BYTES
      if (!this.stream && this.chunks.length === 0 && this.streams && streamFrom < end) {
        this.openStream(streamFrom, end - streamFrom)
      }
      this.fetchChunks(offset, this.stream?.offset ?? end)
      const chunk = this.chunks.shift()
      if (chunk) {
        const bytes = await chunk.bytes
        if (bytes.byteLength !== chunk.length) {
          this.reset()
        }
        return bytes.subarray(0, length)
      }
      const { stream } = this
      if (!stream) {
        break
      }
      let opened: RemoteMediaStream | null = null
      try {
        opened = await stream.opened
        return (await opened.next()).subarray(0, length)
      } catch {
        // Chunk reads carry on from here, and say so if the host itself is gone.
        this.streams = opened?.delivered() ?? false
        this.reset()
      }
    }
    throw new Error('Media request cancelled')
  }

  close(): void {
    this.closed = true
    this.reset()
  }

  private openStream(offset: number, length: number): void {
    const opened = this.source.openStream(offset, length)
    opened.catch(() => {})
    this.stream = { offset, opened }
  }

  private fetchChunks(offset: number, end: number): void {
    let from = offset + this.chunks.reduce((total, chunk) => total + chunk.length, 0)
    while (this.chunks.length < LEAD_CHUNKS && from < end) {
      const length = Math.min(MAX_FILE_RANGE_READ_BYTES, end - from)
      const bytes = this.source.readChunk(from, length)
      // Only the read that reaches this chunk reports its failure.
      bytes.catch(() => {})
      this.chunks.push({ length, bytes })
      from += length
    }
  }

  private reset(): void {
    this.chunks = []
    const { stream } = this
    this.stream = null
    stream?.opened.then(
      (opened) => opened.close(),
      () => {}
    )
  }
}
