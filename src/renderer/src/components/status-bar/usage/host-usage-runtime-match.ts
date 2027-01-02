import type {
  ProviderRateLimits,
  RateLimitRuntimeTarget,
  RateLimitState
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import { accountDistroKey } from '#shared/agent-accounts/runtime-selection'

type AccountProvider = 'claude' | 'codex'

export function matchesRuntime(
  target: RateLimitRuntimeTarget,
  reading: RateLimitRuntimeTarget
): boolean {
  if (reading.runtime !== target.runtime) {
    return false
  }
  if (target.runtime === 'host') {
    return !reading.wslDistro
  }
  if (!reading.wslDistro?.trim()) {
    return false
  }
  if (!target.wslDistro) {
    return true
  }
  return accountDistroKey(reading.wslDistro) === accountDistroKey(target.wslDistro)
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
  const seen = new Set(paired.map(accountDistroKey))
  const result: string[] = []
  for (const provider of ['claude', 'codex'] as const) {
    const distro = localUsageDistro(local, provider)
    if (distro && !seen.has(accountDistroKey(distro))) {
      seen.add(accountDistroKey(distro))
      result.push(distro)
    }
  }
  return result
}
