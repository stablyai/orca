const PCM_CHUNK_BYTES = 16_000 * 2 * 0.2

export class DoubaoPcmChunker {
  private buffer = Buffer.alloc(PCM_CHUNK_BYTES)
  private length = 0

  constructor(private readonly onChunk: (chunk: Buffer) => boolean) {}

  push(samples: Float32Array): void {
    const bytes = Buffer.allocUnsafe(samples.length * 2)
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    for (let i = 0; i < samples.length; i += 1) {
      const sample = Math.max(-1, Math.min(1, samples[i]))
      view.setInt16(i * 2, Math.round(sample < 0 ? sample * 0x8000 : sample * 0x7fff), true)
    }
    let offset = 0
    while (offset < bytes.byteLength) {
      const copied = Math.min(PCM_CHUNK_BYTES - this.length, bytes.byteLength - offset)
      bytes.copy(this.buffer, this.length, offset, offset + copied)
      this.length += copied
      offset += copied
      if (this.length === PCM_CHUNK_BYTES) {
        const keepGoing = this.onChunk(this.buffer)
        this.buffer = Buffer.alloc(PCM_CHUNK_BYTES)
        this.length = 0
        if (!keepGoing) {
          return
        }
      }
    }
  }

  flush(): Buffer | null {
    if (this.length === 0) {
      return null
    }
    const remainder = this.buffer.subarray(0, this.length)
    this.buffer = Buffer.alloc(PCM_CHUNK_BYTES)
    this.length = 0
    return remainder
  }
}
