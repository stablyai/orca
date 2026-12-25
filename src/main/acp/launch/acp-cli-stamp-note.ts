import { createHash } from 'node:crypto'

const CLI_STAMP_DIGEST_HEX_CHARS = 16
const CLI_STAMP_NOTE = ' cli='
const CLI_STAMP_PATTERN = /^[0-9a-f]{16}$/
/** Matches daemon `MAX_KEEP_NAME_CHARS` so appending a CLI stamp never causes the daemon to drop `launchNote`. */
const MAX_RELAY_LAUNCH_NOTE_CHARS = 128

export function acpCliStampDigest(raw: string): string {
  return createHash('sha256').update(raw).digest('hex').slice(0, CLI_STAMP_DIGEST_HEX_CHARS)
}

/** Appends a compact spawn-time CLI stamp digest to a relay launch note when it fits the daemon cap. */
export function withCliStampNote(note: string, cliStamp: string | null | undefined): string {
  if (!cliStamp || !CLI_STAMP_PATTERN.test(cliStamp)) {
    return note
  }
  const next = `${note}${CLI_STAMP_NOTE}${cliStamp}`
  return next.length <= MAX_RELAY_LAUNCH_NOTE_CHARS ? next : note
}

/** Extracts a trailing `cli=<digest>` token from a relay launch note before account/tools parsing. */
export function splitCliStampNote(note: string | undefined): {
  note: string | undefined
  cliStamp: string | undefined
} {
  const at = note?.lastIndexOf(CLI_STAMP_NOTE) ?? -1
  if (note === undefined || at === -1) {
    return { note, cliStamp: undefined }
  }
  const candidate = note.slice(at + CLI_STAMP_NOTE.length)
  if (!CLI_STAMP_PATTERN.test(candidate)) {
    return { note, cliStamp: undefined }
  }
  return { note: note.slice(0, at), cliStamp: candidate }
}
