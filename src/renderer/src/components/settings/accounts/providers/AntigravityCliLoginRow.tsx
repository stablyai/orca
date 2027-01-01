import { cliLoginLabel } from '#shared/agent-accounts/cli-login-label'
import type { AntigravityAccountState } from '#shared/agent-accounts/antigravity/antigravity-account-types'
import type { AntigravityCliLogin } from '#shared/agent-accounts/antigravity/antigravity-cli-login'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { useTranslate } from '@/i18n/use-translate'
import { formatTimeAgo } from '../../../status-bar/usage/provider-usage-labels'
import { Button } from '../../../ui/button'
import { AccountCard } from '../account-card'
import { AccountUsageDetails, AccountUsageSummary } from '../account-card-usage'
import { AccountTextTooltip } from '../account-cut-text'
import { SignInAgainButton } from '../account-problem'
import { AddCliLoginButton, NoCliLoginButton } from '../add-cli-login'
import { joinAccountDetails } from '../scope/accounts-pane-runtime'

export type AntigravityCliLoginView = AntigravityCliLogin<
  NonNullable<AntigravityAccountState['currentAccount']>
> & {
  hint: string
  /** "Expired 12/19/2026" once agy can't renew it. */
  expiredOn: string | null
  usage: ProviderRateLimits | null
  /** Adds an account to Orca, as + does. */
  signIn: { start: () => void; disabled: boolean }
  /** A gcloud login is in use instead, or agy is too old to hold a second account. */
  canAdd: boolean
}

/** "Sign in" or "Sign in again", on the row and on the closed provider. */
export function AntigravityCliLoginSignIn({
  cli
}: {
  cli: AntigravityCliLoginView
}): React.JSX.Element | null {
  const t = useTranslate()
  const identity = joinAccountDetails([cliLoginLabel('antigravity', t), cli.login?.email])
  return cli.login === null ? (
    <NoCliLoginButton signIn={cli.signIn} identity={identity} hint={cli.hint} />
  ) : cli.expiredOn ? (
    <SignInAgainButton
      identity={identity}
      problem={{ lines: [cli.expiredOn] }}
      disabled={cli.signIn.disabled}
      onSignIn={cli.signIn.start}
    />
  ) : null
}

/** The login agy itself uses on this host, apart from the accounts saved in Orca. */
export function AntigravityCliLoginRow({
  cli,
  adc,
  busy,
  selecting,
  onShow,
  onSelect
}: {
  cli: AntigravityCliLoginView
  adc: boolean
  busy: boolean
  selecting: boolean
  onShow: () => void
  onSelect: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { login, hint, usage } = cli
  const name = cliLoginLabel('antigravity', t)
  const email = login?.email
  const identity = joinAccountDetails([name, email])
  const needsSignIn = login === null || cli.expiredOn !== null
  const lastRead =
    !cli.active && usage?.updatedAt
      ? t('accounts.antigravity.lastReadAgo', 'Last read {{time}}', {
          time: formatTimeAgo(usage.updatedAt, t)
        })
      : null
  return (
    <AccountCard
      title={email ?? name}
      label={identity}
      offer={
        login?.unread ? (
          <AccountTextTooltip
            text={t(
              'accounts.antigravity.unreadDetail',
              'Show the account to see which one. macOS may ask you to allow keychain access.'
            )}
          >
            <Button type="button" variant="outline" size="toolbar" disabled={busy} onClick={onShow}>
              {t('accounts.antigravity.showAccount', 'Show account')}
            </Button>
          </AccountTextTooltip>
        ) : (
          login &&
          !needsSignIn &&
          cli.savedId === null &&
          cli.canAdd && <AddCliLoginButton signIn={cli.signIn} identity={identity} />
        )
      }
      active={cli.active && Boolean(login) && !adc}
      selecting={selecting}
      info={login && !needsSignIn ? <AccountUsageDetails limits={usage} /> : null}
      usage={login ? <AccountUsageSummary limits={usage} provider="antigravity" /> : undefined}
      problem={cli.expiredOn ? { lines: [cli.expiredOn] } : null}
      action={needsSignIn && !adc ? <AntigravityCliLoginSignIn cli={cli} /> : undefined}
      shortAction={login === null}
      notes={[hint, lastRead]}
      facts={email ? [name] : undefined}
      fullFacts={[hint]}
      onSelect={cli.active ? undefined : onSelect}
      selectDisabled={busy}
    />
  )
}
