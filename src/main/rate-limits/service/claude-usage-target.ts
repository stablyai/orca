import { localAccountRuntimeTargetKey } from '../../../shared/agent-accounts/local-account-runtime'
import type { ClaudeStatusLineRateLimits } from '../../../shared/agent-usage/rate-limits/claude-statusline-rate-limits'
import type { RateLimitRuntimeTarget } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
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
  private readonly deadlines = new Map<string, number>()

  remember(attempted: ClaudeUsageTarget | undefined, deadline: number | undefined): void {
    if (!attempted || !deadline || deadline <= Date.now() || !Number.isFinite(deadline)) {
      return
    }
    this.prune()
    const key = claudeAccountKey(attempted, attempted.accountId ?? null)
    this.deadlines.set(key, Math.max(deadline, this.deadlines.get(key) ?? 0))
  }

  private prune(): void {
    const now = Date.now()
    for (const [key, deadline] of this.deadlines) {
      if (deadline <= now) {
        this.deadlines.delete(key)
      }
    }
  }

  active(
    target: ClaudeUsageTarget,
    selected?: (target: RateLimitRuntimeTarget) => string | null
  ): boolean {
    this.prune()
    if (!this.deadlines.size) {
      return false
    }
    const accountId = target.accountId === undefined ? selected?.(target) : target.accountId
    return this.deadlines.has(claudeAccountKey(target, accountId ?? null))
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

export class PendingClaudeDefault extends PendingClaudeReceipts {
  checking = false

  async confirm(isCurrent: () => boolean): Promise<boolean> {
    this.checking = true
    try {
      // One shared follow-up covers a stale read and any conflicting posts that joined it.
      for (let attempt = 0; attempt < 2; attempt++) {
        const last = this.receipts.at(-1)
        const result = await refreshWslDefaultDistro()
        if (!isCurrent() || !this.receipts.length) {
          return false
        }
        if (result === 'invalidated') {
          continue
        }
        const distro = getDefaultWslDistro({ cachedOnly: true })?.toLowerCase()
        if (
          (result === 'fresh' && last === this.receipts.at(-1)) ||
          this.receipts.every(({ source }) => source.wslDistro?.toLowerCase() === distro)
        ) {
          return true
        }
      }
      return false
    } finally {
      this.checking = false
    }
  }
}
