import { pipeline, Transform, type Readable } from 'node:stream'
import { constants, createZstdDecompress } from 'node:zlib'

/** Cap decompressed transcript output so a small `.jsonl.zst` cannot exhaust CPU or memory. */
export const MAX_ZSTD_TRANSCRIPT_DECOMPRESSED_BYTES = 64 * 1024 * 1024

export class ZstdTranscriptSizeLimitError extends Error {
  constructor(public readonly maxBytes: number) {
    super(`Compressed transcript exceeds ${maxBytes} byte decompressed size limit`)
    this.name = 'ZstdTranscriptSizeLimitError'
  }
}

export function isDeterministicZstdDecodeError(error: unknown): boolean {
  if (error instanceof ZstdTranscriptSizeLimitError) {
    return true
  }
  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : null
  return (
    typeof code === 'string' &&
    ((code.startsWith('ZSTD_error_') && code !== 'ZSTD_error_memory_allocation') ||
      /^(?:Z_(?:BUF|DATA|STREAM|VERSION)_ERROR|Z_NEED_DICT)$/.test(code))
  )
}

export function isZstdTranscriptPath(path: string): boolean {
  const lower = path.toLowerCase()
  return lower.endsWith('.zst') || lower.endsWith('.zstd')
}

/** Pipes raw compressed bytes through the zstd decoder with an optional decompressed-size budget; errors surface on the output. */
export function zstdTranscriptStream(
  raw: Readable,
  maxDecompressedBytes = Infinity,
  { allowTornEnd = false }: { allowTornEnd?: boolean } = {}
): Readable {
  // Flushing at the end of input accepts an unfinished last frame; corrupt bytes still fail.
  const decoder = createZstdDecompress(
    allowTornEnd ? { finishFlush: constants.ZSTD_e_flush } : undefined
  )
  if (!Number.isFinite(maxDecompressedBytes)) {
    // pipeline links lifetimes so an early close of the decoded stream releases the raw stream's fd.
    pipeline(raw, decoder, () => undefined)
    return decoder
  }
  let decompressedBytes = 0
  const limiter = new Transform({
    transform(chunk, _encoding, callback) {
      const length = Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(chunk)
      decompressedBytes += length
      if (decompressedBytes > maxDecompressedBytes) {
        callback(new ZstdTranscriptSizeLimitError(maxDecompressedBytes))
        return
      }
      callback(null, chunk)
    }
  })
  pipeline(raw, decoder, limiter, () => undefined)
  return limiter
}

/** Collects at most `length` decompressed bytes; compressed transcripts are small enough to keep in memory. */
export async function readZstdTranscriptSlice(stream: Readable, length: number): Promise<Buffer> {
  const parts: Buffer[] = []
  let total = 0
  for await (const chunk of stream) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    parts.push(buffer)
    total += buffer.length
    if (total >= length) {
      break
    }
  }
  return Buffer.concat(parts).subarray(0, Math.min(total, length))
}
