import { createReadStream } from 'node:fs'
import { zstdTranscriptStream } from '../../../native-chat/transcript-streaming/transcript-zstd-decompression'

const MAX_UNPACKED_BYTES = 64 * 1024 * 1024

/** The sweep keeps oversized rollouts. The estimate needs only their admitted prefix. */
export async function readAdmittedZstdRollout(
  filePath: string,
  retainBytes = MAX_UNPACKED_BYTES
): Promise<Buffer | null> {
  const raw = createReadStream(filePath)
  const unpacked = zstdTranscriptStream(raw)
  const parts: Buffer[] = []
  let total = 0
  try {
    for await (const chunk of unpacked) {
      const remaining = retainBytes - total
      const buffer: Buffer = chunk
      total += buffer.length
      if (total > MAX_UNPACKED_BYTES) {
        return null
      }
      if (remaining > 0) {
        parts.push(buffer.subarray(0, remaining))
      }
    }
    return Buffer.concat(parts, Math.min(total, retainBytes))
  } finally {
    unpacked.destroy()
    raw.destroy()
  }
}
