import type { ProviderRateLimits } from '../agent-usage/rate-limits/rate-limit-types'
import { spentLimitWindowsUntil } from '../agent-usage/rate-limits/rate-limit-spent-windows'

type SpentAccount = { id: string; label: string; resetsAt: number | null }

export type NextAccountInOrder =
  | { kind: 'account'; id: string; nextSpent?: SpentAccount }
  | { kind: 'all-spent'; firstBack: number | null; nextSpent: SpentAccount }
  | { kind: 'next-spent'; nextSpent: SpentAccount }
  | { kind: 'none'; currentLabel?: string }
  | { kind: 'blocked' }

export type ChatAccountRecovery = NextAccountInOrder & { validUntil: number }

export type AccountRecoveryCandidate = {
  id: string
  label: string
  signedIn: boolean
  canOpen: boolean
  spentUntil?: number | null
  /** Covered accounts spend the same allowance as System default. */
  quotaId?: null
}

type AccountOrderRead = {
  accounts: readonly AccountRecoveryCandidate[]
  current: { id?: string | null; label?: string; spentUntil?: number | null }
  holds?: ReadonlyMap<string | null, number | null>
}

export type AccountOrderAdvance = { accountId: string | null; spentUntil: number | null }

export function laterAccountReset(left?: number | null, right?: number | null) {
  return left === null || right === null
    ? null
    : left === undefined
      ? right
      : Math.max(left, right ?? left)
}

export type HostNextAccount =
  | { kind: 'not-exhausted' | 'already-advanced' }
  | Exclude<NextAccountInOrder, { kind: 'account' }>
  | (Extract<NextAccountInOrder, { kind: 'account' }> & { advance: AccountOrderAdvance })

/** Undefined is unknown or room, null is known spent with no reset. Paid overage adds no room. */
export function subscriptionSpentUntil(
  reading: ProviderRateLimits | null,
  modelWindow: 'fableWeekly' | undefined,
  now: number
): number | null | undefined {
  if (reading?.status !== 'ok') {
    return undefined
  }
  return spentLimitWindowsUntil(
    [reading.session, reading.weekly, reading.monthly, modelWindow && reading[modelWindow]],
    Number.POSITIVE_INFINITY,
    now
  )
}

export function nextAccountInOrder(input: AccountOrderRead): NextAccountInOrder {
  let nextSpent: SpentAccount | undefined
  let firstBack = input.current.spentUntil ?? Number.POSITIVE_INFINITY
  let historyBlocked = false
  for (const account of input.accounts) {
    if (account.id === input.current.id || !account.signedIn) {
      continue
    }
    if (!account.canOpen) {
      historyBlocked = true
      continue
    }
    const hold = input.holds?.get(account.quotaId === null ? null : account.id)
    const spentUntil = laterAccountReset(account.spentUntil, hold)
    if (spentUntil === undefined) {
      return { kind: 'account', id: account.id, ...(nextSpent && { nextSpent }) }
    }
    nextSpent ??= { id: account.id, label: account.label, resetsAt: spentUntil }
    firstBack = Math.min(firstBack, spentUntil ?? Number.POSITIVE_INFINITY)
  }
  if (nextSpent) {
    return input.current.spentUntil === undefined
      ? { kind: 'next-spent', nextSpent }
      : { kind: 'all-spent', nextSpent, firstBack: Number.isFinite(firstBack) ? firstBack : null }
  }
  return historyBlocked ? { kind: 'blocked' } : { kind: 'none', currentLabel: input.current.label }
}
