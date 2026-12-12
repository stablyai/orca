import {
  getClaudeOrganizationLabel,
  getManagedAccountInlineLabel
} from '../../../../shared/agent-accounts/managed-account-display-names'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type {
  ClaudeManagedAccountSummary,
  ClaudeRateLimitAccountsState
} from '../../../../shared/agent-accounts/managed-account-types'

/** Display label for a selected Claude account row; null is System default. */
export function getClaudeAccountLabel(
  state: Pick<ClaudeRateLimitAccountsState, 'accounts'>,
  accountId: string | null | undefined
): string {
  if (accountId == null) {
    return translate('accounts.claude.systemDefault', 'System default')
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
