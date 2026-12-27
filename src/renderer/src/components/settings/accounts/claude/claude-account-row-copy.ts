import type { ClaudeRateLimitAccountsState } from '../../../../../../shared/agent-accounts/managed-account-types'
import { getManagedAccountPrimaryLabel } from '../../../../../../shared/agent-accounts/managed-account-display-names'
import type { Translate } from '@/i18n/use-translate'
import {
  formatClaudeMismatchedLogin,
  getClaudeAccountOrganizationLabel
} from '@/lib/provider-accounts/claude-account-label'
import { getProviderAccountRuntime } from '../../../provider-accounts/provider-account-visibility'
import {
  accountFacts,
  formatLastSignedIn,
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
  const status = mismatchedLogin
    ? t(
        'accounts.claude.signedInAsOther',
        'Signed in as {{value0}} instead. Sign in again to use this account',
        { value0: mismatchedLogin }
      )
    : account.needsSignIn
      ? t('accounts.claude.signInRequired', 'Sign in again to use this account')
      : null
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
    facts: accountFacts([organization, status ? null : plan]),
    email: namedEmail,
    status,
    identity,
    menuLabel: account.displayName || isWsl || organization ? identity : name,
    runtimeLabel,
    mismatchedLogin,
    lastSignedIn: formatLastSignedIn(account.lastAuthenticatedAt, t, intlLocale)
  }
}
