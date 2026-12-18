import type { AntigravityAccountState } from '../../shared/agent-accounts/antigravity/antigravity-account-types'
import type {
  ClaudeRateLimitAccountsState,
  CodexRateLimitAccountsState,
  ManagedDataAccountsState
} from '../../shared/agent-accounts/managed-account-types'
import {
  getClaudeOrganizationLabel,
  getManagedAccountInlineLabel,
  getManagedAccountLookupNames,
  getOptionalEmailAccountInlineLabel
} from '../../shared/agent-accounts/managed-account-display-names'
import { isSafeDisplayText } from '../../shared/text/display-text-safety'

type AccountsBlock = {
  systemDefault?: CodexRateLimitAccountsState['systemDefault']
  systemDefaultEmail?: string
  systemDefaultMayBeCopied?: boolean
  systemDefaultNeedsSignIn?: ClaudeRateLimitAccountsState['systemDefaultNeedsSignIn']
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

function savedSystemProfile(label: string, block: AccountsBlock): string {
  const codex = block.systemDefault
  const email =
    label === 'Claude'
      ? !block.systemDefaultNeedsSignIn &&
        !block.systemDefaultMayBeCopied &&
        block.systemDefaultEmail
      : label === 'Codex' && codex?.hasAuth && codex.authKind === 'oauth' && codex.email
  if (
    typeof email !== 'string' ||
    email.length > 320 ||
    !isSafeDisplayText(email) ||
    !/^[^\s@]+@[^\s@]+$/.test(email)
  ) {
    return ''
  }
  // A copied email can also be a managed account selector for select or rm.
  const key = email.toLowerCase()
  const collides = getManagedAccountLookupNames(block.accounts).some(
    ({ id, names }) => id.toLowerCase() === key || names.some((name) => name?.toLowerCase() === key)
  )
  return collides ? '' : `  Saved profile (display only) ${email}`
}

export function formatAccountsBlock(label: string, block: AccountsBlock): string {
  const hostAccountId = block.activeAccountIdsByRuntime?.host ?? block.activeAccountId
  const system = `  system  System default${hostAccountId === null ? ' (active)' : ''}${savedSystemProfile(label, block)}`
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
