import type {
  ProviderRateLimits,
  RateLimitRuntimeTarget,
  RateLimitState,
  UsageReadingAccount
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { claudeAccountDistroKey } from '../../../../../shared/claude-account-identity'
import { getCodexStatusWslKey } from '../accounts/status-bar-runtime-targets'

type AccountProvider = 'claude' | 'codex'

export function matchesRuntime(
  provider: AccountProvider,
  target: RateLimitRuntimeTarget,
  reading: UsageReadingAccount
): boolean {
  if (reading.runtime !== target.runtime) {
    return false
  }
  if (target.runtime === 'host') {
    return true
  }
  if (!reading.wslDistro) {
    return false
  }
  if (!target.wslDistro) {
    return true
  }
  return provider === 'claude'
    ? claudeAccountDistroKey(reading.wslDistro) === claudeAccountDistroKey(target.wslDistro)
    : getCodexStatusWslKey(reading.wslDistro).toLowerCase() ===
        getCodexStatusWslKey(target.wslDistro).toLowerCase()
}

export function stampedUsageDistro(limits: ProviderRateLimits | null | undefined): string | null {
  const metadata = limits?.usageMetadata
  const stamp = metadata?.readingAccount ?? metadata?.attemptedAccount
  return stamp?.runtime === 'wsl' ? stamp.wslDistro?.trim() || null : null
}

/** A default WSL target has no name until the desktop attributes a read to a distro. */
export function localUsageDistro(local: RateLimitState, provider: AccountProvider): string | null {
  const target = provider === 'claude' ? local.claudeTarget : local.codexTarget
  if (target.runtime !== 'wsl') {
    return null
  }
  return target.wslDistro?.trim() || stampedUsageDistro(local[provider])
}

export function unpairedUsageDistros(
  local: RateLimitState,
  paired: readonly (string | null)[]
): string[] {
  const seen = new Set(paired.map(claudeAccountDistroKey))
  const result: string[] = []
  for (const provider of ['claude', 'codex'] as const) {
    const distro = localUsageDistro(local, provider)
    if (distro && !seen.has(claudeAccountDistroKey(distro))) {
      seen.add(claudeAccountDistroKey(distro))
      result.push(distro)
    }
  }
  return result
}
