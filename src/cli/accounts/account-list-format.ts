import type { AntigravityAccountState } from '../../shared/agent-accounts/antigravity/antigravity-account-types'
import type { ManagedDataAccountsState } from '../../shared/agent-accounts/managed-account-types'
import type { ManualAccountSwitchResult } from '../../shared/agent-accounts/manual-account-switch-types'
import {
  getClaudeOrganizationLabel,
  getManagedAccountInlineLabel,
  getOptionalEmailAccountInlineLabel
} from '../../shared/agent-accounts/managed-account-display-names'
import { printResult } from '../output/command-result-output'

type AccountsBlock = {
  accounts: readonly {
    id: string
    email: string
    displayName?: string
    needsSignIn?: true
    organizationName?: string | null
    organizationUuid?: string | null
  }[]
  activeAccountId: string | null
  activeAccountIdsByRuntime?: {
    host: string | null
    wsl: Record<string, string | null>
  }
}

export function formatDataAccounts(label: string, state: ManagedDataAccountsState): string {
  const system = `  system  System default${state.activeAccountId === null ? ' (active)' : ''}`
  if (state.accounts.length === 0) {
    return `No managed ${label} accounts.\n${system}`
  }
  return `Managed ${label} accounts (${state.accounts.length}):\n${system}\n${state.accounts
    .map(
      (account) =>
        `  ${account.id}  ${account.label}${account.id === state.activeAccountId ? ' (active)' : ''}`
    )
    .join('\n')}`
}

export function formatAccountsBlock(label: string, block: AccountsBlock): string {
  const hostAccountId = block.activeAccountIdsByRuntime?.host ?? block.activeAccountId
  const system = `  system  System default${hostAccountId === null ? ' (active)' : ''}`
  if (block.accounts.length === 0) {
    return `No managed ${label} accounts.\n${system}`
  }
  const activeAccountIds = new Set([
    block.activeAccountId,
    block.activeAccountIdsByRuntime?.host,
    ...Object.values(block.activeAccountIdsByRuntime?.wsl ?? {})
  ])
  // Why the id: `orca account select --account` needs it when one email signs into several orgs.
  const lines = block.accounts.map((account) => {
    const organization = getClaudeOrganizationLabel(account)
    return `  ${account.id}  ${getManagedAccountInlineLabel(account)}${
      organization ? `  ${organization}` : ''
    }${activeAccountIds.has(account.id) ? ' (active)' : ''}${
      account.needsSignIn ? ' (sign in again in Orca Settings > AI Provider Accounts)' : ''
    }`
  })
  return `Managed ${label} accounts (${block.accounts.length}):\n${system}\n${lines.join('\n')}`
}

/** Antigravity has no system default: one saved account always owns the native login. */
export function formatAntigravityAccounts(state: AntigravityAccountState): string {
  if (state.accounts.length === 0) {
    return 'No managed Antigravity accounts.'
  }
  return `Managed Antigravity accounts (${state.accounts.length}):\n${state.accounts
    .map(
      (account) =>
        `  ${account.id}  ${getOptionalEmailAccountInlineLabel(account, account.subject ?? account.id)}${
          account.id === state.activeAccountId ? ' (active)' : ''
        }${
          // An agy still running on another account can hold the login between launches.
          account.id === state.selectedAccountId && account.id !== state.activeAccountId
            ? ' (selected)'
            : ''
        }`
    )
    .join('\n')}`
}

export function formatManualSwitchCliNote(
  manualSwitch: ManualAccountSwitchResult | undefined
): string | null {
  if (!manualSwitch || manualSwitch.keptCount <= 0) {
    return null
  }
  const base =
    manualSwitch.keptCount === 1
      ? '1 running chat or terminal stayed on its account.'
      : `${manualSwitch.keptCount} running chats and terminals stayed on their accounts.`
  const blocked = manualSwitch.blocked.map((group) => group.message).join(' ')
  return blocked ? `${base} ${blocked}` : base
}

export function printAccountSelectResult<T extends { manualSwitch?: ManualAccountSwitchResult }>(
  response: Parameters<typeof printResult<T>>[0],
  json: boolean,
  format: (state: T) => string
): void {
  const note = formatManualSwitchCliNote(response.result.manualSwitch)
  printResult(response, json, (state) => (note ? `${format(state)}\n${note}` : format(state)))
  if (json && note) {
    process.stderr.write(`${note}\n`)
  }
}
