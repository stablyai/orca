import {
  getClaudeOrganizationLabel,
  getManagedAccountInlineLabel
} from '../../../../shared/agent-accounts/managed-account-display-names'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type {
  ClaudeManagedAccountSummary,
  ClaudeMismatchedFolderLogin,
  ClaudeRateLimitAccountsState
} from '../../../../shared/agent-accounts/managed-account-types'

/** Format a mismatched folder login for warning copy. */
export function formatClaudeMismatchedLogin(
  login: ClaudeMismatchedFolderLogin,
  t: Translate = translate
): string {
  const organization = getClaudeAccountOrganizationLabel(login, t)
  return organization ? `${login.email} (${organization})` : login.email
}

/** Status-bar detail/hint copy for a Claude account that needs sign-in. */
export function getClaudeStatusSignInCopy(
  account: Pick<ClaudeManagedAccountSummary, 'needsSignIn' | 'mismatchedLogin'>
): { detail: string | null; hint: string | undefined } {
  if (account.mismatchedLogin) {
    const label = formatClaudeMismatchedLogin(account.mismatchedLogin)
    return {
      detail: translate('accounts.claude.signedInAsOtherShort', 'Signed in as {{value0}} instead', {
        value0: label
      }),
      hint: translate(
        'accounts.claude.signedInAsOther',
        'Signed in as {{value0}} instead. Sign in again to use this account',
        { value0: label }
      )
    }
  }
  return account.needsSignIn
    ? {
        detail: translate('auto.components.status.bar.StatusBar.signedOutAccounts', 'Signed out'),
        hint: translate('accounts.claude.signInRequired', 'Sign in again to use this account')
      }
    : { detail: null, hint: undefined }
}

/** Display label for a selected Claude account row; null is System default. */
export function getClaudeAccountLabel(
  state: Pick<ClaudeRateLimitAccountsState, 'accounts' | 'systemDefaultDisplayName'>,
  accountId: string | null | undefined,
  runtime: 'host' | 'wsl' = 'host'
): string {
  if (accountId == null) {
    return (
      (runtime === 'host' && state.systemDefaultDisplayName) ||
      translate('accounts.claude.systemDefault', 'System default')
    )
  }
  const account = state.accounts.find((entry) => entry.id === accountId)
  return account
    ? getManagedAccountInlineLabel(account)
    : translate('accounts.claude.unnamedAccount', 'Claude account')
}

/** Organization of a Claude account row; null when it is unknown. */
export function getClaudeAccountOrganizationLabel(
  account: Pick<ClaudeManagedAccountSummary, 'organizationName' | 'organizationUuid'>,
  t: Translate = translate
): string | null {
  return getClaudeOrganizationLabel(account, (suffix) =>
    t('accounts.claude.organizationSuffix', 'Organization ···{{suffix}}', { suffix })
  )
}
