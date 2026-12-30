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

/** Whether the CLI's own login is one of the saved accounts; null when that can't be told. The address
 *  alone doesn't prove it: one address can hold several subscriptions. */
export function cliLoginIsSaved(
  provider: 'claude' | 'codex',
  {
    claudeAccounts,
    codexAccounts,
    accountRuntime
  }: Pick<AccountsPaneSectionModel, 'claudeAccounts' | 'codexAccounts' | 'accountRuntime'>
): boolean | null {
  // Only the host's login names itself, never a WSL distro's.
  if (accountRuntime.runtime !== 'host') {
    return null
  }
  if (provider === 'claude') {
    const { systemDefaultEmail: email, systemDefaultOrganizationUuid: organizationUuid } =
      claudeAccounts
    if (claudeAccounts.accounts.length === 0) {
      return false
    }
    if (!email || !organizationUuid) {
      return null
    }
    const login = claudeAccountIdentityKey({ email, organizationUuid })
    return claudeAccounts.accounts.some((a) => claudeAccountIdentityKey(a) === login)
  }
  const login = codexAccounts.systemDefault
  if (codexAccounts.accounts.length === 0 || login?.authKind === 'api-key') {
    return false
  }
  if (!login?.providerAccountId) {
    return null
  }
  return codexAccounts.accounts.some(
    (account) =>
      getProviderAccountRuntime(account).runtime === 'host' &&
      account.providerAccountId === login.providerAccountId &&
      normalizeCodexAccountEmail(account.email) === normalizeCodexAccountEmail(login.email)
  )
}

/** The provider whose + it starts, or that sign-in itself where the provider's own section holds it. */
type CliLoginSignIn =
  | { provider: 'claude' | 'codex'; signIn?: undefined }
  | { provider?: undefined; signIn: { start: () => void; disabled: boolean } }

/** The sign-in that + starts, on the CLI login's own row: `hint` says why it is offered there. */
function StartSignInButton({
  provider,
  signIn,
  identity,
  label,
  hint,
  noLogin = false
}: CliLoginSignIn & {
  identity: string
  label: string
  hint: string
  noLogin?: boolean
}): React.JSX.Element | null {
  const directory = useContext(ProviderDirectory)
  const trackAction = useTrackAccountAction()
  const start = signIn ?? (provider && directory?.signInNew(provider))
  if (!start) {
    return null
  }
  return (
    <AccountTextTooltip text={hint}>
      <Button
        type="button"
        variant="outline"
        size="toolbar"
        disabled={start.disabled}
        aria-label={`${label} · ${identity}`}
        onClick={() => {
          trackAction(noLogin ? 'sign_in_again' : 'add_cli_login')
          start.start()
        }}
      >
        {label}
      </Button>
    </AccountTextTooltip>
  )
}

/** Signs in to the CLI's account once more, as an account Orca keeps. The CLI's login stays as it is. */
export function AddCliLoginButton(props: CliLoginSignIn & { identity: string }): React.JSX.Element {
  const t = useTranslate()
  return (
    <StartSignInButton
      {...props}
      label={t('accounts.cliLogin.add', 'Add to Orca')}
      hint={t(
        'accounts.cliLogin.addHint',
        'Sign in once more so automatic switching can use this account.'
      )}
    />
  )
}

/** Where the CLI has no login at all: adds an account to Orca and puts it in use. */
export function NoCliLoginButton(
  props: CliLoginSignIn & { identity: string; hint: string }
): React.JSX.Element {
  const t = useTranslate()
  return <StartSignInButton {...props} label={t('accounts.cliLogin.signIn', 'Sign in')} noLogin />
}
