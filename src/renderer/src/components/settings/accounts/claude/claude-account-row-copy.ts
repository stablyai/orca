import type { ClaudeRateLimitAccountsState } from '../../../../../../shared/agent-accounts/managed-account-types'
import { getManagedAccountPrimaryLabel } from '../../../../../../shared/agent-accounts/managed-account-display-names'
import type { Translate } from '@/i18n/use-translate'
import {
  formatClaudeMismatchedLogin,
  getClaudeAccountOrganizationLabel
} from '@/lib/provider-accounts/claude-account-label'
import type { AccountProblem } from '../account-problem'
import { getProviderAccountRuntime } from '../../../provider-accounts/provider-account-visibility'
import {
  formatLastSignedIn,
  accountDetailLine,
  getClaudeAccountRuntimeLabel,
  joinAccountDetails
} from '../scope/accounts-pane-runtime'

export function claudeAccountRowCopy({
  account,
  plan,
  scopeRuntimeLabel,
  isRemoteScope,
  t,
  intlLocale
}: {
  account: ClaudeRateLimitAccountsState['accounts'][number]
  plan: string | null
  scopeRuntimeLabel: string
  isRemoteScope: boolean
  t: Translate
  intlLocale?: string
}) {
  const isWsl = getProviderAccountRuntime(account).runtime === 'wsl'
  const name = getManagedAccountPrimaryLabel(account)
  // A named row keeps its sign-in email visible, most of all when it needs signing in.
  const namedEmail = account.displayName ? account.email : null
  const organization = getClaudeAccountOrganizationLabel(account, t)
  const runtimeLabel = getClaudeAccountRuntimeLabel(account, scopeRuntimeLabel)
  const mismatchedLogin = account.mismatchedLogin
    ? formatClaudeMismatchedLogin(account.mismatchedLogin, t)
    : null
  const lastSignedIn = formatLastSignedIn(account.lastAuthenticatedAt, t, intlLocale)
  const reason = mismatchedLogin
    ? t(
        'accounts.claude.signedInAsOther',
        'Signed in as {{value0}} instead. Sign in again to use this account',
        { value0: mismatchedLogin }
      )
    : account.needsSignIn
      ? t('accounts.claude.signInRequired', 'Sign in again to use this account')
      : null
  const problem: AccountProblem | null = reason
    ? { lines: [reason, ...(lastSignedIn ? [lastSignedIn] : [])] }
    : null
  // Claude names a personal organization after the address, which the row already shows.
  const ownOrganization = [`${account.email}'s Organization`, `${account.email}’s Organization`]
  const shownOrganization =
    organization && ownOrganization.includes(organization) ? null : organization
  const identity = joinAccountDetails([
    'Claude',
    name,
    namedEmail,
    organization,
    isRemoteScope && isWsl ? scopeRuntimeLabel : null,
    runtimeLabel
  ])
  return {
    name,
    detail: accountDetailLine([namedEmail, shownOrganization, plan]),
    fullDetail: accountDetailLine([namedEmail, organization, plan]),
    problem,
    identity,
    menuLabel: account.displayName || isWsl || organization ? identity : name,
    runtimeLabel,
    lastSignedIn
  }
}
