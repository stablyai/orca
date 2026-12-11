import { resolveCodexHomeProcessLockKey } from '../../../codex-cli/codex-home-process-lock'
import type { CodexRateLimitFetchOptions } from './codex-rate-limit-fetch-options'

export type RefreshRetry = { available: boolean }

let refreshRetries: Map<string, RefreshRetry> | null = null

/** While a person's Refresh runs, each Codex home it checks may send one held request. */
export async function withCodexUsageRetry<T>(refresh: () => Promise<T>): Promise<T> {
  const retries = new Map<string, RefreshRetry>()
  refreshRetries = retries
  try {
    return await refresh()
  } finally {
    if (refreshRetries === retries) {
      refreshRetries = null
    }
  }
}

export function refreshRetryFor(
  options: CodexRateLimitFetchOptions | undefined
): RefreshRetry | null {
  if (!refreshRetries || options?.withoutRefreshRetry) {
    return null
  }
  const home = resolveCodexHomeProcessLockKey(options?.codexHomePath)
  const retry = refreshRetries.get(home) ?? { available: true }
  refreshRetries.set(home, retry)
  return retry
}
