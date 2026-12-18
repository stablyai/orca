import { hostSystemDefaultUsageId } from '../../../../../shared/agent-accounts/host-system-default-usage'
import { isSameUsageSlot } from '../../../../../shared/agent-usage/rate-limits/account-usage-observations'
import type {
  ProviderRateLimits,
  RateLimitState
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  accountUsageUpdateKey,
  applyAccountUsageUpdates,
  type AccountUsageUpdate
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-usage-updates'

function usageSlot(reading: ProviderRateLimits | null | undefined) {
  const meta = reading?.usageMetadata
  return meta?.readingAccount ?? meta?.attemptedAccount ?? meta?.authFailureAccount
}

function newerThanSnapshot(state: RateLimitState, update: AccountUsageUpdate): boolean | 'reread' {
  const { provider, accountId, rateLimits } = update
  const target = provider === 'claude' ? state.claudeTarget : state.codexTarget
  const rows = provider === 'claude' ? state.inactiveClaudeAccounts : state.inactiveCodexAccounts
  const selected = state[provider]
  const row = accountId === null ? undefined : rows.find((item) => item.accountId === accountId)
  const current = accountId === null ? selected : row?.rateLimits
  const slot = usageSlot(rateLimits)
  const previous = usageSlot(current)
  const defaultWsl = accountId === null && target.runtime === 'wsl' && target.wslDistro == null
  if (
    defaultWsl &&
    slot?.runtime === 'wsl' &&
    slot.wslDistro &&
    !isSameUsageSlot(previous, slot) &&
    (!current || rateLimits.updatedAt >= current.updatedAt)
  ) {
    return 'reread'
  }
  if (current && rateLimits.updatedAt <= Math.max(current.updatedAt, row?.updatedAt ?? 0)) {
    return false
  }
  // Older hosts omit attribution. Never replace an attributed reading with an anonymous one.
  if (!slot) {
    return !previous && !defaultWsl
  }
  if (previous && !isSameUsageSlot(previous, slot)) {
    return false
  }
  const id = slot.accountId ?? hostSystemDefaultUsageId(provider, slot)
  if (accountId !== null) {
    return (
      accountId === id &&
      (slot.runtime === 'host' || !!slot.wslDistro) &&
      !isSameUsageSlot(slot, usageSlot(selected))
    )
  }
  // Only the matching selected slot above can identify the default distro.
  const matchesTarget = defaultWsl
    ? previous?.runtime === 'wsl'
    : isSameUsageSlot(slot, { ...target, accountId: slot.accountId })
  // A saved login can share the selected host slot with the inactive System default row.
  const sharedSystemLogin = slot.runtime === 'host' && slot.accountId === null && !!previous
  return matchesTarget && (sharedSystemLogin || !rows.some((item) => item.accountId === id))
}

function rememberNewest(
  buffer: Map<string, AccountUsageUpdate>,
  key: string,
  update: AccountUsageUpdate
): void {
  const previous = buffer.get(key)
  if (!previous || update.rateLimits.updatedAt >= previous.rateLimits.updatedAt) {
    buffer.set(key, update)
  }
}

const FIRST_RETRY_MS = 500
const MAX_RETRY_MS = 30_000

export function createInitialUsageSnapshot(
  fetchSnapshot: () => Promise<RateLimitState>,
  publish: (snapshot: RateLimitState) => void,
  stopWatching: () => void
) {
  let done = false
  let demanded = false
  let reading = false
  let activation = 0
  let delay = FIRST_RETRY_MS
  let retry: ReturnType<typeof setTimeout> | undefined
  const updates = new Map<string, AccountUsageUpdate>()

  function finish(): void {
    if (!done) {
      done = true
      clearTimeout(retry)
      updates.clear()
      stopWatching()
    }
  }

  async function read(): Promise<void> {
    if (done || !demanded || reading) {
      return
    }
    reading = true
    const started = activation
    const before = new Map(updates)
    let state: RateLimitState
    try {
      state = await fetchSnapshot()
    } catch {
      reading = false
      if (done || !demanded) {
        return
      }
      if (activation !== started) {
        return read()
      }
      retry = setTimeout(() => void read(), delay)
      delay = Math.min(delay * 2, MAX_RETRY_MS)
      return
    }
    reading = false
    if (!done && demanded) {
      const newer = new Map<string, AccountUsageUpdate>()
      for (const [key, delta] of updates) {
        const newerUsage = newerThanSnapshot(state, delta)
        if (newerUsage === 'reread') {
          // A read started after this delta can authoritatively settle an unnamed target.
          if (before.get(key) !== delta) {
            return read()
          }
        } else if (newerUsage) {
          rememberNewest(newer, accountUsageUpdateKey(delta), delta)
        }
      }
      finish()
      publish(applyAccountUsageUpdates(state, [...newer.values()]))
    }
  }

  return {
    finish,
    push(state: RateLimitState) {
      finish()
      publish(state)
    },
    remember(deltas: readonly AccountUsageUpdate[]) {
      if (done) {
        return
      }
      for (const delta of deltas) {
        // The selected slot can change owners between attempts.
        const slot = usageSlot(delta.rateLimits)
        const key = JSON.stringify([
          delta.provider,
          delta.accountId,
          slot?.accountId,
          slot?.runtime,
          slot?.wslDistro?.toLowerCase()
        ])
        rememberNewest(updates, key, delta)
      }
    },
    setDemand(active: boolean): Promise<void> | undefined {
      if (done || demanded === active) {
        return
      }
      demanded = active
      if (!active) {
        clearTimeout(retry)
        delay = FIRST_RETRY_MS
        return
      }
      activation++
      return read()
    }
  }
}
