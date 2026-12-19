// A file state that gave no version is asked again after this, doubling up to the cap: a one-off
// failure (a slow first run) recovers, and a wrapper that never prints Claude's version stays cheap.
const CLAUDE_VERSION_RETRY_MS = 60_000
const CLAUDE_VERSION_RETRY_MAX_MS = 60 * 60_000

/** When `version` last asked without an answer, and how many times in a row. */
export type ClaudeVersionMiss = { at: number; count: number }

/** Whether a version read may run `--version` now; when it may, it counts as the next miss until
 *  the run answers. */
export function takeClaudeVersionRetry(
  facts: { versionMiss?: ClaudeVersionMiss },
  now: number
): boolean {
  const miss = facts.versionMiss
  if (
    miss &&
    now - miss.at <
      Math.min(CLAUDE_VERSION_RETRY_MS * 2 ** (miss.count - 1), CLAUDE_VERSION_RETRY_MAX_MS)
  ) {
    return false
  }
  facts.versionMiss = { at: now, count: (miss?.count ?? 0) + 1 }
  return true
}
