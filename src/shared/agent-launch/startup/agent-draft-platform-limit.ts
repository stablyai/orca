const WIN32_INLINE_DRAFT_LIMIT_CHARS = 24_000
/** Linux/macOS execve caps a single argv/env string at 128 KiB (MAX_ARG_STRLEN). */
const POSIX_SINGLE_STRING_LIMIT_BYTES = 128 * 1024
/** ARG_MAX on the platforms Orca runs on is at least 2 MiB; keep a margin for the rest of the env. */
const POSIX_ARG_ENV_LIMIT_BYTES = 2 * 1024 * 1024

const encoder = new TextEncoder()

function utf8Bytes(value: string): number {
  return encoder.encode(value).byteLength
}

export function inlineAgentDraftFitsPlatform(args: {
  command: string
  env?: Record<string, string>
  platform: NodeJS.Platform
}): boolean {
  if (args.platform === 'win32') {
    const envChars = Object.entries(args.env ?? {}).reduce(
      (total, [key, value]) => total + key.length + value.length,
      0
    )
    // Windows argv/env ceilings require large drafts to use post-ready paste.
    return args.command.length + envChars <= WIN32_INLINE_DRAFT_LIMIT_CHARS
  }
  // POSIX has the same shape of limit, measured in bytes: one oversized carrier entry makes the
  // spawn fail with E2BIG, which would strand the worker after its terminal was created.
  const entries = Object.entries(args.env ?? {})
  if (entries.some(([key, value]) => utf8Bytes(`${key}=${value}`) >= POSIX_SINGLE_STRING_LIMIT_BYTES)) {
    return false
  }
  const total =
    utf8Bytes(args.command) +
    entries.reduce((sum, [key, value]) => sum + utf8Bytes(`${key}=${value}`) + 1, 0)
  return total <= POSIX_ARG_ENV_LIMIT_BYTES
}
