import { redactFailure } from './worker-turn-stop-wording'

// Kept with an undecided rest; the report shows only the end of it.
export const STORED_OUTPUT_MAX_CHARS = 2_000

/** Shown for stored words that cannot be shown safely. */
export const RESTORED_OUTPUT_OMITTED =
  '[Omitted: Orca stored these words cut short before redacting them.]'

/** A rest's last words as stored: the end, without trailing blank lines, which must not take the
 *  place of the words before them. A background wait also keeps, beside them, the words for its
 *  later quiet-wait notice, which only that notice reads: redacted whole, then cut, since a
 *  credential cut at the front would lose what its redactor matches. `withQuietWaitWords` is false
 *  for a rest seen again, whose stored copy stands. */
export function storedWords(
  report: { reason: string; lastOutput?: string },
  withQuietWaitWords: boolean
): { lastOutput: string; quietWaitWords?: string } | null {
  if (report.lastOutput === undefined) {
    return null
  }
  const cut = (words: string) => words.trimEnd().slice(-STORED_OUTPUT_MAX_CHARS)
  return {
    lastOutput: cut(report.lastOutput),
    ...(withQuietWaitWords && report.reason === 'background-wait'
      ? { quietWaitWords: cut(redactFailure(report.lastOutput)) }
      : {})
  }
}

/** The words a restored notice may show. A rest stored without them by an older build kept only
 *  the stop report's copy, cut before any redaction: at the limit, a secret cut at the front (a key
 *  block's BEGIN line, a token's prefix) escapes its redactor, so those words are replaced by a fixed
 *  note. Shorter words are whole, and the notice redacts them as it does live words. */
export function restoredWords(lastOutput: unknown, redacted: unknown): string | undefined {
  if (typeof redacted === 'string') {
    return redacted
  }
  if (typeof lastOutput !== 'string') {
    return undefined
  }
  return lastOutput.length >= STORED_OUTPUT_MAX_CHARS ? RESTORED_OUTPUT_OMITTED : lastOutput
}
