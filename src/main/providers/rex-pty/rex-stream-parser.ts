import { StringDecoder } from 'node:string_decoder'

const MAX_METADATA = 1024 * 1024

export class RexStreamParser {
  private readonly prefix: Buffer
  private readonly end = Buffer.from('\x1b\\')
  private pending: Buffer = Buffer.alloc(0)
  private metadataStorage?: Buffer
  private readonly decoder = new StringDecoder('utf8')

  constructor(
    nonce: bigint,
    private emit: (text: string) => void,
    private metadata: (data: unknown) => void
  ) {
    this.prefix = Buffer.from(`\x1b_rex1;${nonce.toString()};`)
  }

  feed(data: Buffer): void {
    // The only non-metadata carry is a short prefix from the previous feed.
    if (!this.metadataStorage && this.pending.length && data.length) {
      data = Buffer.concat([this.pending, data])
      this.pending = Buffer.alloc(0)
    }
    while (data.length) {
      if (this.metadataStorage) {
        // Search only the new bytes, including a terminator split at the boundary.
        const split = this.pending.at(-1) === this.end[0] && data[0] === this.end[1]
        const end = split ? 1 : data.indexOf(this.end)
        const complete = end !== -1
        const take = complete ? end + (split ? 0 : this.end.length) : data.length
        this.appendMetadata(data.subarray(0, take))
        if (!complete) {
          return
        }
        const event = JSON.parse(
          this.pending.subarray(this.prefix.length, -this.end.length).toString()
        )
        this.pending = Buffer.alloc(0)
        this.metadataStorage = undefined
        data = data.subarray(take)
        this.metadata(event)
        continue
      }
      const at = data.indexOf(this.prefix)
      if (at === -1) {
        let keep = Math.min(data.length, this.prefix.length - 1)
        while (keep && !data.subarray(-keep).equals(this.prefix.subarray(0, keep))) {
          keep--
        }
        this.output(data.subarray(0, data.length - keep))
        this.pending = Buffer.from(data.subarray(data.length - keep))
        return
      }
      this.output(data.subarray(0, at))
      // Grow geometrically: at most O(n) total copies, even with one-byte frames.
      this.metadataStorage = Buffer.allocUnsafe(256)
      this.appendMetadata(this.prefix)
      data = data.subarray(at + this.prefix.length)
    }
  }

  private appendMetadata(bytes: Buffer): void {
    const size = this.pending.length + bytes.length
    if (size > MAX_METADATA) {
      throw new Error('Rex metadata too large')
    }
    let storage = this.metadataStorage!
    if (size > storage.length) {
      storage = Buffer.allocUnsafe(Math.min(MAX_METADATA, Math.max(size, storage.length * 2)))
      this.pending.copy(storage)
      this.metadataStorage = storage
    }
    bytes.copy(storage, this.pending.length)
    this.pending = storage.subarray(0, size)
  }

  private output(bytes: Buffer): void {
    const text = this.decoder.write(bytes)
    if (text) {
      this.emit(text)
    }
  }
}
