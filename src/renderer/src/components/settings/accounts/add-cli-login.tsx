import { useContext } from 'react'
import { normalizeCodexAccountEmail } from '#shared/agent-accounts/codex-account-display-label'
import { claudeAccountIdentityKey } from '#shared/claude-account-identity'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../ui/button'
import { getProviderAccountRuntime } from '../../provider-accounts/provider-account-visibility'
import { useTrackAccountAction } from './account-action-telemetry'
import { AccountTextTooltip } from './account-cut-text'
import { ProviderDirectory } from './account-provider'
import type { AccountsPaneSectionModel } from './accounts-pane-types'

/** Whether the CLI's own login is one of the saved accounts. The address alone doesn't prove it:
 *  one address can hold several subscriptions. */
export function cliLoginIsSaved(
  provider: 'claude' | 'codex',
  { claudeAccounts, codexAccounts }: AccountsPaneSectionModel
): boolean {
  if (provider === 'claude') {
    const { systemDefaultEmail: email, systemDefaultOrganizationUuid: organizationUuid } =
      claudeAccounts
    const login = organizationUuid ? claudeAccountIdentityKey({ email, organizationUuid }) : null
    return (
      login !== null && claudeAccounts.accounts.some((a) => claudeAccountIdentityKey(a) === login)
    )
  }
  const login = codexAccounts.systemDefault
  return (
    Boolean(login?.providerAccountId) &&
    codexAccounts.accounts.some(
      (account) =>
        getProviderAccountRuntime(account).runtime === 'host' &&
        account.providerAccountId === login?.providerAccountId &&
        normalizeCodexAccountEmail(account.email) === normalizeCodexAccountEmail(login?.email)
    )
  )
}

/** Signs in to the CLI's account once more, as an account Orca keeps. The CLI's login stays as it is. */
export function AddCliLoginButton({
  provider,
  identity
}: {
  provider: 'claude' | 'codex'
  identity: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const directory = useContext(ProviderDirectory)
  const trackAction = useTrackAccountAction()
  if (!directory) {
    return null
  }
  const { start, disabled } = directory.signInNew(provider)
  const label = t('accounts.cliLogin.add', 'Add to Orca')
  return (
    <AccountTextTooltip
      text={t(
        'accounts.cliLogin.addHint',
        'Sign in once more so automatic switching can use this account.'
      )}
    >
      <Button
        type="button"
        variant="outline"
        size="toolbar"
        disabled={disabled}
        aria-label={`${label} · ${identity}`}
        onClick={() => {
          trackAction('add_cli_login')
          start()
        }}
      >
        {label}
      </Button>
    </AccountTextTooltip>
  )
}
