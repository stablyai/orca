import type {
  InactiveAccountUsage,
  ProviderRateLimits
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { ClaudeRateLimitAccountsState } from '../../../../../shared/agent-accounts/managed-account-types'
import {
  getManagedAccountInlineLabel,
  getManagedAccountPrimaryLabel
} from '../../../../../shared/agent-accounts/managed-account-display-names'
import { emptyClaudeAccountsState } from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import type { OwnerUsageRateLimits } from '../usage/use-owner-usage-rate-limits'
import { getOwnerAccountRows } from './owner-account-rows'
import { resolveClaudeStatusAccountState } from './status-bar-claude-accounts'

const EMPTY_CLAUDE_ACCOUNTS = emptyClaudeAccountsState()

/** A saved Claude account no runtime is using, metered beside the active Claude chip. */
export type ClaudeAccountMeter = {
  accountId: string
  /** Name or email, for menu rows and overflow names. */
  shortLabel: string
  /** Name with its email, as the account switcher shows it. */
  label: string
  /** Its own reading, or an idle/fetching stand-in until one arrives. */
  limits: ProviderRateLimits
}

/** One meter per saved account that is not selected on the host or any WSL distro, in roster order. */
export function getClaudeAccountMeters(
  state: ClaudeRateLimitAccountsState,
  inactive: readonly InactiveAccountUsage[]
): ClaudeAccountMeter[] {
  const activeIds = new Set(
    [
      state.activeAccountIdsByRuntime?.host ?? state.activeAccountId,
      ...Object.values(state.activeAccountIdsByRuntime?.wsl ?? {})
    ].filter(Boolean)
  )
  const readings = new Map(inactive.map((entry) => [entry.accountId, entry]))
  return state.accounts
    .filter((account) => !activeIds.has(account.id))
    .map((account) => {
      const entry = readings.get(account.id)
      return {
        accountId: account.id,
        shortLabel: getManagedAccountPrimaryLabel(account),
        label: getManagedAccountInlineLabel(account),
        limits: entry?.rateLimits ?? {
          provider: 'claude',
          session: null,
          weekly: null,
          updatedAt: 0,
          error: null,
          status: entry?.isFetching ? 'fetching' : 'idle'
        }
      }
    })
}

/** A status bar usage chip; saved Claude accounts each get one beside the active Claude chip. */
export type UsageChip = { key: string; p: ProviderRateLimits; account?: ClaudeAccountMeter }

/** The owner's saved-account meters, which ones the user keeps shown, and the bar's chips in order. */
export function getClaudeAccountChips(
  ownerUsage: OwnerUsageRateLimits,
  settings: Parameters<typeof resolveClaudeStatusAccountState>[0],
  hiddenIds: readonly string[],
  providers: readonly ProviderRateLimits[],
  enabled: boolean
): { meters: ClaudeAccountMeter[]; shown: ClaudeAccountMeter[]; usageChips: UsageChip[] } {
  // Why: a WSL owner's snapshot carries no saved-account readings, so its meters would stay pending.
  const owner =
    enabled && !ownerUsage.owner?.wslHostDistro
      ? getOwnerAccountRows(
          'claude',
          ownerUsage,
          resolveClaudeStatusAccountState(settings, EMPTY_CLAUDE_ACCOUNTS, null),
          EMPTY_CLAUDE_ACCOUNTS
        )
      : null
  const meters = owner ? getClaudeAccountMeters(owner.roster, owner.inactiveAccounts) : []
  const shown = meters.filter((meter) => !hiddenIds.includes(meter.accountId))
  const accountChips = shown.map((meter): UsageChip => ({
    key: `claude:${meter.accountId}`,
    p: meter.limits,
    account: meter
  }))
  const usageChips = providers.flatMap((p): UsageChip[] =>
    p.provider === 'claude' ? [{ key: p.provider, p }, ...accountChips] : [{ key: p.provider, p }]
  )
  // Why: the account meters have their own toggles, so they stay when the Claude chip is off.
  if (!providers.some((p) => p.provider === 'claude')) {
    usageChips.push(...accountChips)
  }
  return { meters, shown, usageChips }
}
