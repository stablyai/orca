import { localAccountRuntimeTargetKey } from '../../../shared/agent-accounts/local-account-runtime'
import type { RateLimitRuntimeTarget } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { getDefaultWslDistro } from '../../wsl/discovery/distro-catalog'
import { isWslDistroForgotten } from '../../wsl/discovery/wsl-forgotten-distros'

export type ClaudeUsageTarget = RateLimitRuntimeTarget & { accountId?: string | null }

export function currentClaudeTarget(
  target: RateLimitRuntimeTarget,
  selected?: (target: RateLimitRuntimeTarget) => string | null
): ClaudeUsageTarget {
  if (target.runtime === 'host') {
    return target
  }
  const wslDistro = target.wslDistro ?? getDefaultWslDistro({ cachedOnly: true })
  if (!wslDistro || isWslDistroForgotten(wslDistro)) {
    return { runtime: 'wsl', wslDistro: null }
  }
  const concrete = { runtime: 'wsl', wslDistro } as const
  return { ...concrete, accountId: selected?.(concrete) }
}

export function sameClaudeTarget(left: ClaudeUsageTarget, right: ClaudeUsageTarget): boolean {
  return (
    localAccountRuntimeTargetKey(left) === localAccountRuntimeTargetKey(right) &&
    left.accountId === right.accountId
  )
}

export function matchesClaudeTarget(
  target: ClaudeUsageTarget,
  source: ClaudeUsageTarget | undefined,
  allowDiscovery = false
): boolean {
  if (target.runtime === 'host') {
    return !source || (source.runtime === 'host' && !source.wslDistro)
  }
  return (
    source?.runtime === 'wsl' &&
    !!source.wslDistro &&
    ((allowDiscovery && !target.wslDistro && !isWslDistroForgotten(source.wslDistro)) ||
      (localAccountRuntimeTargetKey(target) === localAccountRuntimeTargetKey(source) &&
        (target.accountId === undefined ||
          source.accountId === undefined ||
          target.accountId === source.accountId)))
  )
}
