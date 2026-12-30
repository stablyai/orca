import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { splitTranscriptStreamLines } from '../../native-chat/transcript-streaming/transcript-stream-lines'
import {
  isZstdTranscriptPath,
  zstdTranscriptStream
} from '../../native-chat/transcript-streaming/transcript-zstd-decompression'

/** Tool output can be huge; nothing read here needs a longer record. */
const MAX_RECORD_BYTES = 1024 * 1024

/** Reads what DeepSeek Harness has added to one session log since the last read. */
export class DshSessionLogTail {
  private path: string | null = null
  private offset = 0

  constructor(private readonly locate: () => Promise<string | null>) {}

  async read(keep: (line: string) => boolean): Promise<string[]> {
    this.path ??= await this.locate()
    const size = this.path ? (await stat(this.path)).size : 0
    if (!this.path || size <= this.offset) {
      return []
    }
    const compressed = isZstdTranscriptPath(this.path)
    const raw = createReadStream(this.path, { start: this.offset, end: size - 1 })
    const lines: string[] = []
    let consumed = 0
    try {
      const stream = compressed ? zstdTranscriptStream(raw) : raw
      for await (const record of splitTranscriptStreamLines(stream, MAX_RECORD_BYTES)) {
        if (record.terminated) {
          consumed += record.byteLength
          if (keep(record.line)) {
            lines.push(record.line)
          }
        }
      }
    } catch (error) {
      // The last frame is still being written: read it again, whole, next time.
      if (error instanceof Error && 'code' in error && error.code === 'Z_BUF_ERROR') {
        return []
      }
      throw error
    }
    this.offset = compressed ? size : this.offset + consumed
    return lines
  }
}
