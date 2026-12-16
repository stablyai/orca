import { useAppStoreKey, useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { useShallow } from '@/store/shallow'
import { emptyClaudeAccountsState } from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import { resolveClaudeAccountsUsageTemplate } from '../../../../../shared/status-bar/status-bar-usage-format'
import type { OwnerUsageRateLimits } from '../usage/use-owner-usage-rate-limits'
import {
  getClaudeAccountUsageReadings,
  type ClaudeAccountUsageReading
} from '../usage/claude-account-usage-format'
import { getOwnerAccountRows } from './owner-account-rows'
import {
  resolveClaudeStatusAccountState,
  type ClaudeAccountSettings
} from './status-bar-claude-accounts'

const EMPTY_CLAUDE_ACCOUNTS = emptyClaudeAccountsState()

function pickClaudeAccountSettings(
  value: ClaudeAccountSettings | null | undefined
): ClaudeAccountSettings | null {
  return value
    ? {
        claudeManagedAccounts: value.claudeManagedAccounts,
        activeClaudeManagedAccountIdsByRuntime: value.activeClaudeManagedAccountIdsByRuntime,
        activeClaudeManagedAccountId: value.activeClaudeManagedAccountId,
        managedAccountDisplayNames: value.managedAccountDisplayNames
      }
    : null
}

/** Saved-account readings for the opt-in per-account Usage format; undefined until the user sets one. */
export function useClaudeAccountUsageReadings(
  ownerUsage: OwnerUsageRateLimits
): ClaudeAccountUsageReading[] | undefined {
  const optedIn = useAppStoreKey(
    'statusBarUsageFormat',
    (format) => resolveClaudeAccountsUsageTemplate(format) !== null
  )
  // Why paused: opted-out users must not re-render the usage area on every settings change.
  const settings = useAppStoreKeyWhen(
    optedIn,
    'settings',
    useShallow(pickClaudeAccountSettings),
    null
  )
  if (!optedIn || !settings) {
    return undefined
  }
  // Why the owner's rows: names and readings must come from the host the Claude chip shows.
  const rows = getOwnerAccountRows(
    'claude',
    ownerUsage,
    resolveClaudeStatusAccountState(settings, EMPTY_CLAUDE_ACCOUNTS, null),
    EMPTY_CLAUDE_ACCOUNTS
  )
  return getClaudeAccountUsageReadings(rows.roster, rows.inactiveAccounts)
}
