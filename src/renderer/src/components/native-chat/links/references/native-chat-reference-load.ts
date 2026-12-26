import { loadBackgroundGitHubPreview } from '../previews/github-background-preview-admission'

// A private, deleted or unreachable target is asked again on hover, not each time it scrolls past.
const FAILED_RETRY_MS = 5 * 60_000
const FAILED_LIMIT = 500
const failedAt = new Map<string, number>()

function rememberFailure(key: string): void {
  failedAt.delete(key)
  failedAt.set(key, Date.now())
  const oldest = failedAt.keys().next().value
  if (failedAt.size > FAILED_LIMIT && oldest !== undefined) {
    failedAt.delete(oldest)
  }
}

/** Reads a link's details for its pill: two at a time across every chat, and never throws. */
export async function loadBackgroundReference(
  key: string,
  load: () => Promise<unknown>,
  signal: AbortSignal
): Promise<void> {
  if (Date.now() - (failedAt.get(key) ?? -FAILED_RETRY_MS) < FAILED_RETRY_MS) {
    return
  }
  const value = await loadBackgroundGitHubPreview(load, signal).catch(() => null)
  if (value) {
    failedAt.delete(key)
  } else if (!signal.aborted) {
    rememberFailure(key)
  }
}
