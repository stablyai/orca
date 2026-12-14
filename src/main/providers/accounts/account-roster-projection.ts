import { getManagedAccountDisplayName } from '../../../shared/agent-accounts/managed-account-display-names'
import { normalizeProviderAccountOrder } from '../../../shared/agent-accounts/provider-account-order'
import {
  ACCOUNT_ROSTER_MAX_ROWS,
  type AccountRosterImportV1Params
} from '../../../shared/rpc-contract/accounts/account-roster-import-params'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { readPausedAccountIds } from '../../../shared/settings/paused-accounts'
import { normalizeClaudeRuntimeSelection } from '../../claude-accounts/selection/runtime-selection'
import { normalizeCodexRuntimeSelection } from '../../codex-accounts/account-management/runtime-selection'
import {
  claudeRosterSourceKey,
  codexRosterSourceKey,
  isHostClaudeAccount,
  isHostCodexAccount,
  trimRosterId
} from './account-roster-match'

export type AccountRosterProjectionSections = {
  claude?: boolean
  codex?: boolean
  automaticAccountSwitching?: boolean
}

function projectProvider<TAccount extends { id: string }, TRow>(
  provider: 'claude' | 'codex',
  settings: GlobalSettings,
  rawAccounts: readonly TAccount[],
  activeId: string | null,
  keyOf: (account: TAccount) => string | null,
  toRow: (account: TAccount, displayName: string | null, paused: boolean) => TRow
): { accounts: TRow[]; selectedIndex: number | null } {
  const ordered = normalizeProviderAccountOrder(
    rawAccounts,
    settings.providerAccountOrder?.[provider]
  )
  const paused = readPausedAccountIds(settings, provider)
  const seen = new Map<string, number>()
  const accounts: TRow[] = []
  let selectedIndex: number | null = null
  for (const account of ordered) {
    if (accounts.length >= ACCOUNT_ROSTER_MAX_ROWS) {
      break
    }
    const key = keyOf(account)
    if (!key) {
      continue
    }
    const existingIdx = seen.get(key)
    if (existingIdx !== undefined) {
      if (account.id === activeId && selectedIndex === null) {
        selectedIndex = existingIdx
      }
      continue
    }
    seen.set(key, accounts.length)
    if (account.id === activeId) {
      selectedIndex = accounts.length
    }
    const name =
      getManagedAccountDisplayName(settings.managedAccountDisplayNames, provider, account.id) ??
      null
    accounts.push(toRow(account, name, paused.has(account.id)))
  }
  return { accounts, selectedIndex }
}

/** Metadata-only projection of host-runtime saved accounts; never reads folders, usage, or tokens. */
export function projectAccountRosterImportV1(
  settings: GlobalSettings,
  sections: AccountRosterProjectionSections
): AccountRosterImportV1Params {
  const result: AccountRosterImportV1Params = { version: 1 }
  if (sections.claude) {
    result.claude = projectProvider(
      'claude',
      settings,
      settings.claudeManagedAccounts.filter(isHostClaudeAccount),
      normalizeClaudeRuntimeSelection(settings).host,
      (a) =>
        a.organizationUuid
          ? claudeRosterSourceKey({ email: a.email, organizationUuid: a.organizationUuid })
          : null,
      (a, displayName, paused) => ({
        email: a.email.trim(),
        organizationUuid: a.organizationUuid!.trim(),
        organizationName: trimRosterId(a.organizationName),
        displayName,
        paused
      })
    )
  }
  if (sections.codex) {
    result.codex = projectProvider(
      'codex',
      settings,
      settings.codexManagedAccounts.filter(isHostCodexAccount),
      normalizeCodexRuntimeSelection(settings).host,
      codexRosterSourceKey,
      (a, displayName, paused) => ({
        email: a.email.trim(),
        workspaceAccountId: trimRosterId(a.workspaceAccountId),
        providerAccountId: trimRosterId(a.providerAccountId),
        workspaceLabel: trimRosterId(a.workspaceLabel),
        displayName,
        paused
      })
    )
  }
  if (
    sections.automaticAccountSwitching &&
    typeof settings.automaticAccountSwitching === 'boolean'
  ) {
    result.automaticAccountSwitching = settings.automaticAccountSwitching
  }
  return result
}
