// Why: one regex scan over a line cannot be interrupted, and its cost grows with the square of the line's length.
export const MAX_TOKENIZED_LINE_LENGTH = 1000
// Why: TextMate checks this between regex scans, so a pathological line ends instead of freezing the window.
const LINE_TIME_LIMIT_MS = 50
const LINE_ATTEMPTS = 3

/**
 * Runs `tokenize` on `line` under the per-line limits. Null when the line is
 * too long or keeps running out of time.
 */
export function tokenizeLineWithinLimits<Result extends { stoppedEarly: boolean }>(
  line: string,
  tokenize: (line: string, timeLimitMs: number) => Result,
  attempts = LINE_ATTEMPTS
): Result | null {
  if (line.length > MAX_TOKENIZED_LINE_LENGTH) {
    return null
  }
  let result = tokenize(line, LINE_TIME_LIMIT_MS)
  // Why: the first lines through a grammar also compile its regexes, which happens only once.
  for (let attempt = 1; result.stoppedEarly && attempt < attempts; attempt += 1) {
    result = tokenize(line, LINE_TIME_LIMIT_MS)
  }
  return result.stoppedEarly ? null : result
}
