import { localAccountRuntimeTargetKey } from '../../../shared/agent-accounts/local-account-runtime'
import type { ClaudeStatusLineRateLimits } from '../../../shared/agent-usage/rate-limits/claude-statusline-rate-limits'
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

const MAX_PENDING_CLAUDE_RECEIPTS = 64

export class PendingClaudeReceipts {
  lookup?: ClaudeUsageTarget
  receipts: { event: ClaudeStatusLineRateLimits; source: ClaudeUsageTarget }[] = []

  add(event: ClaudeStatusLineRateLimits, source: ClaudeUsageTarget): void {
    if (this.receipts.length >= MAX_PENDING_CLAUDE_RECEIPTS) {
      this.receipts.shift()
    }
    this.receipts.push({ event, source })
  }

  retain(target: ClaudeUsageTarget): void {
    this.receipts = this.receipts.filter(({ source }) => matchesClaudeTarget(target, source, true))
  }

  forTarget(target: ClaudeUsageTarget): PendingClaudeReceipts | undefined {
    const count = this.receipts.length
    this.retain(target)
    if (!this.receipts.length) {
      return undefined
    }
    if (target.wslDistro || this.receipts.length === count) {
      return this
    }
    // Replacing the batch fences the old lookup across a same-name reimport.
    const kept = new PendingClaudeReceipts()
    kept.receipts = this.receipts
    return kept
  }
}
