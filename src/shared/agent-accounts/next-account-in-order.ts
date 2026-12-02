import { normalizeProviderAccountOrder } from './provider-account-order'
import type { ProviderRateLimits } from '../agent-usage/rate-limits/rate-limit-types'
import { spentLimitWindowsUntil } from '../agent-usage/rate-limits/rate-limit-spent-windows'

type SpentAccount = { id: string; label: string; resetsAt: number | null }

export type NextAccountInOrder =
  | { kind: 'account'; id: string; nextSpent?: SpentAccount }
  | { kind: 'all-spent'; firstBack: number | null; nextSpent: SpentAccount }
  | { kind: 'next-spent'; nextSpent: SpentAccount }
  | { kind: 'none'; currentLabel?: string }
  | { kind: 'blocked' }

export type AccountRecoveryCandidate = {
  id: string
  label: string
  signedIn: boolean
  canOpen: boolean
  spentUntil?: number | null
}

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

export function nextAccountInOrder(input: {
  order: readonly string[] | undefined
  accounts: readonly AccountRecoveryCandidate[]
  current: { id?: string; label?: string; spentUntil?: number | null }
}): NextAccountInOrder {
  let nextSpent: SpentAccount | undefined
  let firstBack = input.current.spentUntil ?? Number.POSITIVE_INFINITY
  let historyBlocked = false
  for (const account of normalizeProviderAccountOrder(input.accounts, input.order)) {
    if (account.id === input.current.id || !account.signedIn) {
      continue
    }
    if (!account.canOpen) {
      historyBlocked = true
      continue
    }
    if (account.spentUntil === undefined) {
      return { kind: 'account', id: account.id, ...(nextSpent && { nextSpent }) }
    }
    nextSpent ??= { id: account.id, label: account.label, resetsAt: account.spentUntil }
    firstBack = Math.min(firstBack, account.spentUntil ?? Number.POSITIVE_INFINITY)
  }
  if (nextSpent) {
    return input.current.spentUntil === undefined
      ? { kind: 'next-spent', nextSpent }
      : { kind: 'all-spent', nextSpent, firstBack: Number.isFinite(firstBack) ? firstBack : null }
  }
  return historyBlocked ? { kind: 'blocked' } : { kind: 'none', currentLabel: input.current.label }
}
