import { localAccountRuntimeTargetKey } from '../../../shared/agent-accounts/local-account-runtime'
import type { ClaudeStatusLineRateLimits } from '../../../shared/agent-usage/rate-limits/claude-statusline-rate-limits'
import type {
  RateLimitRuntimeTarget,
  ProviderRateLimits,
  UsageReadingAccount
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import {
  getSelectedClaudeAccountIdForTarget,
  normalizeClaudeAccountSelectionTarget
} from '../../claude-accounts/selection/runtime-selection'
import { getInitialClaudeRateLimitTarget } from '../providers/claude/claude-rate-limit-target'
import { refreshWslDefaultDistro } from '../../wsl/discovery/wsl-default-distro'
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

export function claudeSelectionKey(settings: GlobalSettings): string {
  const target = currentClaudeTarget(
    normalizeClaudeAccountSelectionTarget(getInitialClaudeRateLimitTarget(settings))
  )
  return claudeAccountKey(target, getSelectedClaudeAccountIdForTarget(settings, target))
}

function claudeAccountKey(target: RateLimitRuntimeTarget, accountId: string | null): string {
  return JSON.stringify([localAccountRuntimeTargetKey(target), accountId])
}

// The display follows the selected account, but a 429 stays with the login that made the request.
export class ClaudeRetryAfter {
  private readonly holds = new Map<string, { deadline: number; reading: ProviderRateLimits }>()

  remember(attempted: UsageReadingAccount | undefined, reading: ProviderRateLimits): void {
    const deadline = reading.usageMetadata?.retryAtMs
    if (!attempted || !deadline || deadline <= Date.now() || !Number.isFinite(deadline)) {
      return
    }
    this.prune()
    const key = claudeAccountKey(attempted, attempted.accountId)
    if (deadline > (this.holds.get(key)?.deadline ?? 0)) {
      this.holds.set(key, {
        deadline,
        reading: {
          ...reading,
          usageMetadata: { ...reading.usageMetadata, attemptedAccount: attempted }
        }
      })
    }
  }

  private prune(): void {
    const now = Date.now()
    for (const [key, hold] of this.holds) {
      if (hold.deadline <= now) {
        this.holds.delete(key)
      }
    }
  }

  get(
    target: ClaudeUsageTarget,
    selected?: (target: RateLimitRuntimeTarget) => string | null
  ): ProviderRateLimits | undefined {
    this.prune()
    if (!this.holds.size) {
      return undefined
    }
    const accountId = target.accountId === undefined ? selected?.(target) : target.accountId
    return this.holds.get(claudeAccountKey(target, accountId ?? null))?.reading
  }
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
  checking = false
  receipts: { event: ClaudeStatusLineRateLimits; source: ClaudeUsageTarget }[] = []

  add(event: ClaudeStatusLineRateLimits, source: ClaudeUsageTarget): void {
    if (this.receipts.length >= MAX_PENDING_CLAUDE_RECEIPTS) {
      this.receipts.shift()
    }
    this.receipts.push({ event, source })
  }
}

export class PendingClaudeDefault extends PendingClaudeReceipts {
  retain(target: ClaudeUsageTarget): void {
    this.receipts = this.receipts.filter(({ source }) => matchesClaudeTarget(target, source, true))
  }

  async confirm(isCurrent: () => boolean): Promise<boolean> {
    // One shared follow-up covers a stale read and any conflicting posts that joined it.
    for (let attempt = 0; attempt < 2; attempt++) {
      const last = this.receipts.at(-1)
      const result = await refreshWslDefaultDistro(attempt > 0)
      if (!isCurrent() || !this.receipts.length) {
        return false
      }
      if (result === 'invalidated' || (result === 'joined' && attempt === 0)) {
        continue
      }
      const distro = getDefaultWslDistro({ cachedOnly: true })?.toLowerCase()
      if (
        distro &&
        ((result === 'fresh' && last === this.receipts.at(-1)) ||
          this.receipts.every(({ source }) => source.wslDistro?.toLowerCase() === distro))
      ) {
        return true
      }
    }
    return false
  }
}
