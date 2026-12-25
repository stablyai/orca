import { resolveCodexHomeProcessLockKey } from '../../../codex-cli/codex-home-process-lock'
import {
  managedLinuxAccountId,
  type CodexRateLimitFetchOptions
} from './codex-rate-limit-fetch-options'

export type RefreshRetry = { available: boolean }

let refreshRetries: Map<string, RefreshRetry> | null = null
let runningRefreshes = 0

/** While any person's Refresh runs, each Codex home may send one held request; overlapping Refreshes share it. */
export async function withCodexUsageRetry<T>(refresh: () => Promise<T>): Promise<T> {
  refreshRetries ??= new Map()
  runningRefreshes += 1
  try {
    return await refresh()
  } finally {
    runningRefreshes -= 1
    if (runningRefreshes === 0) {
      refreshRetries = null
    }
  }
}

export function codexUsageHomeKey(options?: CodexRateLimitFetchOptions) {
  const home = resolveCodexHomeProcessLockKey(options?.codexHomePath)
  const id = managedLinuxAccountId(options)
  return id ? `${id}\0${home}` : home
}

export function refreshRetryFor(
  options: CodexRateLimitFetchOptions | undefined
): RefreshRetry | null {
  if (!refreshRetries || options?.withoutRefreshRetry) {
    return null
  }
  const home = codexUsageHomeKey(options)
  const retry = refreshRetries.get(home) ?? { available: true }
  refreshRetries.set(home, retry)
  return retry
}
