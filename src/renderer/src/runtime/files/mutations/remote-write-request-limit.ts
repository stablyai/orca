import { REMOTE_RUNTIME_MAX_FILE_WRITE_CONTENT_BYTES } from '#shared/remote-runtime/remote-runtime-memory-limits'
import { formatFileSize } from '#shared/text/format-bytes'

/** Null when the content fits one request; otherwise the refusal an older host's frame cap needs. */
export function remoteWriteTooLargeError(content: string): Error | null {
  // Why: one UTF-16 unit escapes to at most 6 bytes, so most saves skip encoding.
  if (content.length * 6 + 2 <= REMOTE_RUNTIME_MAX_FILE_WRITE_CONTENT_BYTES) {
    return null
  }
  const bytes = new TextEncoder().encode(JSON.stringify(content)).length
  // Why: size rounds up and limit down, so a refused size never reads at or below its limit.
  return bytes > REMOTE_RUNTIME_MAX_FILE_WRITE_CONTENT_BYTES
    ? new Error(
        `File is too large to save to a remote Orca server (${formatFileSize(bytes, 'up')}; the limit is ${formatFileSize(REMOTE_RUNTIME_MAX_FILE_WRITE_CONTENT_BYTES, 'down')}).`
      )
    : null
}

/** Refuses a save the host's frame cap would reject by dropping the whole connection. */
export function assertRemoteWriteFitsOneRequest(content: string): void {
  const tooLarge = remoteWriteTooLargeError(content)
  if (tooLarge) {
    throw tooLarge
  }
}
