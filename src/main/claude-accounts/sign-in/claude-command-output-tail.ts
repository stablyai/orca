import { decodeShellOutputTail } from '../../windows/windows-shell-output-decoding'

const MAX_COMMAND_OUTPUT_BYTES = 16 * 1024

/** Keeps the tail of a child's raw bytes so the text can be decoded once, in the code page it was written in. */
export function createCommandOutputTail(): { append(chunk: Buffer): void; decode(): string } {
  let chunks: Buffer[] = []
  let bytes = 0
  let truncated = false
  return {
    append(chunk) {
      chunks.push(chunk)
      bytes += chunk.length
      if (bytes <= MAX_COMMAND_OUTPUT_BYTES) {
        return
      }
      const joined = Buffer.concat(chunks)
      const tail = joined.subarray(joined.length - MAX_COMMAND_OUTPUT_BYTES)
      chunks = [tail]
      bytes = tail.length
      truncated = true
    },
    decode() {
      return decodeShellOutputTail(Buffer.concat(chunks), truncated)
    }
  }
}
