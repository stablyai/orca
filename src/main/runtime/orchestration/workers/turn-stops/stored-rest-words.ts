import { redactFailure } from './worker-turn-stop-wording'

// Kept with an undecided rest; the report shows only the end of it.
export const STORED_OUTPUT_MAX_CHARS = 2_000

/** Shown for stored words that cannot be shown safely. */
export const RESTORED_OUTPUT_OMITTED =
  '[Omitted: Orca stored these words cut short before redacting them.]'

/** A rest's last words as stored: redacted whole, before the cut, since a credential cut at the
 *  front would lose what its redactor matches. Trailing blank lines must not take the place of the
 *  words before them. */
export function storedWords(
  lastOutput: string | undefined
): { lastOutput: string; lastOutputRedacted: true } | null {
  return lastOutput === undefined
    ? null
    : {
        lastOutput: redactFailure(lastOutput).trimEnd().slice(-STORED_OUTPUT_MAX_CHARS),
        lastOutputRedacted: true
      }
}

/** Stored words a later notice may show. An older build cut them before redacting: at the limit, a
 *  secret cut at the front (a key block's BEGIN line, a token's prefix) escapes its redactor, so
 *  those words are replaced by a fixed note. */
export function restoredWords(lastOutput: unknown, redacted: unknown): string | undefined {
  if (typeof lastOutput !== 'string') {
    return undefined
  }
  return redacted !== true && lastOutput.length >= STORED_OUTPUT_MAX_CHARS
    ? RESTORED_OUTPUT_OMITTED
    : lastOutput
}
