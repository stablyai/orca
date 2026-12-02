import { isAbsolute, normalize } from 'node:path'
import type { UsageReadingAccount } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { normalizeRuntimePathForComparison } from '../../../shared/file-access/cross-platform-path'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'

export type LiveUsageProvider = 'claude' | 'codex'

export type LiveUsageAccount = {
  account: UsageReadingAccount
  selectedOnHost: boolean
}

export type LiveUsageAccountResolver = (
  provider: LiveUsageProvider,
  home: string
) => LiveUsageAccount | undefined

// Launches and the account services already know these homes. Do no filesystem work on receipt.
export function liveUsageHomeKey(home: string): string | undefined {
  const path = home.trim()
  return isAbsolute(path) && !parseWslUncPath(path)
    ? normalizeRuntimePathForComparison(normalize(path))
    : undefined
}
