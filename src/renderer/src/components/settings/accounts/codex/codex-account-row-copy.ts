import type { CodexRateLimitAccountsState } from '../../../../../../shared/agent-accounts/managed-account-types'
import { getCodexAccountDisplayDetail } from '../../../../../../shared/agent-accounts/codex-account-display-label'
import { getManagedAccountPrimaryLabel } from '../../../../../../shared/agent-accounts/managed-account-display-names'
import type { Translate } from '@/i18n/use-translate'
import { getProviderAccountRuntime } from '../../../provider-accounts/provider-account-visibility'
import {
  formatLastSignedIn,
  getCodexAccountRuntimeLabel,
  joinAccountDetails
} from '../scope/accounts-pane-runtime'

export function codexAccountRowCopy({
  account,
  accounts,
  plan,
  needsReauthentication,
  scopeRuntimeLabel,
  isRemoteScope,
  t,
  intlLocale
}: {
  account: CodexRateLimitAccountsState['accounts'][number]
  accounts: CodexRateLimitAccountsState['accounts']
  plan: string | null
  needsReauthentication: boolean
  scopeRuntimeLabel: string
  isRemoteScope: boolean
  t: Translate
  intlLocale?: string
}) {
  const isWsl = getProviderAccountRuntime(account).runtime === 'wsl'
  const name = getManagedAccountPrimaryLabel(account)
  const namedEmail = account.displayName ? account.email : null
  const detail = getCodexAccountDisplayDetail(account, accounts)
  const runtimeLabel = getCodexAccountRuntimeLabel(account, scopeRuntimeLabel)
  const subtitle = joinAccountDetails([
    namedEmail,
    detail,
    plan,
    needsReauthentication
      ? t(
          'auto.components.settings.AccountsPane.3d245ef7d9',
          'Codex reported this sign-in is out of date'
        )
      : null
  ])
  const identity = joinAccountDetails([
    'Codex',
    name,
    namedEmail,
    detail,
    isRemoteScope && isWsl ? scopeRuntimeLabel : null,
    runtimeLabel
  ])
  return {
    name,
    subtitle,
    identity,
    menuLabel: account.displayName || isWsl || detail ? identity : name,
    runtimeLabel,
    lastSignedIn: formatLastSignedIn(account.lastAuthenticatedAt, t, intlLocale)
  }
}
