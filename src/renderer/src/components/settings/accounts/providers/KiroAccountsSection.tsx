import { useState } from 'react'
import { ExternalLink, LogIn, RefreshCw, ShieldCheck } from 'lucide-react'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { openAppHttpLinkFromAnchor } from '@/lib/browser/navigation/app-http-link-open'
import { cn } from '@/lib/class-names'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { Badge } from '../../../ui/badge'
import { Button } from '../../../ui/button'
import { LoadingSpinner } from '../../../ui/LoadingSpinner'
import { AccountProvider, useAccountFilter } from '../account-provider'
import type { UsageCredentialHost } from '../usage/usage-credential-host'
import { kiroSignInHintCommand, openKiroSignIn } from './kiro-account-sign-in'
import { KIRO_ACCOUNTS_SECTION_ID } from './kiro-accounts-search'
import { useKiroAccountStatus, type KiroAccountRead } from './use-kiro-account-status'

const KIRO_CLI_DOCS_URL = 'https://kiro.dev/docs/cli/'

function KiroAccountDetails({
  read,
  server,
  remote,
  signInCommand,
  t
}: {
  read: KiroAccountRead | null
  server: string | null
  remote: boolean
  signInCommand: string | null
  t: Translate
}): React.JSX.Element {
  if (!read) {
    return <p className="text-xs text-muted-foreground">{t('accounts.kiro.loading', 'Loading…')}</p>
  }
  if (read.kind === 'outdated') {
    return (
      <p className="text-xs text-muted-foreground">
        {t('accounts.kiro.outdated', 'Update Orca on this host to see its Kiro CLI sign-in here.')}
      </p>
    )
  }
  if (read.kind === 'failed') {
    return (
      <>
        <p className="text-xs font-medium">
          {t('accounts.kiro.readFailed', 'Could not read Kiro CLI sign-in')}
        </p>
        <p role="alert" className="text-xs break-words text-destructive">
          {read.message}
        </p>
      </>
    )
  }
  const { status } = read
  if (status.state === 'notInstalled') {
    return (
      <>
        <p className="text-xs font-medium">
          {server
            ? t('accounts.kiro.notInstalledOn', 'Kiro CLI is not installed on {{server}}', {
                server
              })
            : t('accounts.kiro.notInstalled', 'Kiro CLI is not installed')}
        </p>
        <p className="text-xs text-muted-foreground">
          {t('accounts.kiro.installHint', 'Install Kiro CLI, then click Refresh.')}
        </p>
      </>
    )
  }
  if (status.state === 'signedOut') {
    return (
      <>
        <p className="text-xs font-medium">
          {server
            ? t('accounts.kiro.signedOutOn', 'Not signed in to Kiro CLI on {{server}}', { server })
            : t('accounts.kiro.signedOut', 'Not signed in to Kiro CLI')}
        </p>
        <p className="text-xs text-muted-foreground">
          {t(
            'accounts.kiro.signInHint',
            'Sign in opens a terminal that runs this command. Refresh after it finishes.'
          )}
        </p>
        <code className="block font-mono text-xs break-words text-foreground">
          {signInCommand ??
            [
              status.program,
              ...status.prefixArgs,
              remote ? 'login --use-device-flow' : 'login'
            ].join(' ')}
        </code>
      </>
    )
  }
  return (
    <>
      <div className="flex flex-wrap items-center gap-1.5">
        <p className="min-w-0 truncate text-xs font-medium">
          {status.email ?? t('accounts.kiro.signedIn', 'Signed in')}
        </p>
        {status.loginMethod ? <Badge variant="secondary">{status.loginMethod}</Badge> : null}
      </div>
      <p className="text-xs text-muted-foreground">
        {server
          ? t('accounts.kiro.signedInOn', 'Signed in to Kiro CLI on {{server}}.', { server })
          : t('accounts.kiro.signedInDetail', 'Signed in to Kiro CLI.')}
      </p>
    </>
  )
}

/** The Kiro CLI sign-in on the selected host, which Kiro chats there run on. */
export function KiroAccountsSection({
  host,
  hostNamed
}: {
  host: UsageCredentialHost
  hostNamed: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const name = t('auto.lib.agent.catalog.e0247254f2', 'Kiro')
  const { match } = useAccountFilter(name)
  const environmentId = runtimeTargetEnvironmentId(host.owner)
  const { read, loading, refresh } = useKiroAccountStatus(environmentId)
  const [opening, setOpening] = useState(false)
  const status = read?.kind === 'read' ? read.status : null
  const signedIn = status?.state === 'signedIn'
  const server = hostNamed ? host.label : null
  const email = signedIn ? status.email : null
  const signInCommand =
    status?.state === 'signedOut'
      ? kiroSignInHintCommand(host.owner, status, environmentId !== null)
      : null

  const signIn = (): void => {
    setOpening(true)
    void openKiroSignIn(host.owner, refresh).finally(() => setOpening(false))
  }

  return (
    <AccountProvider
      id={KIRO_ACCOUNTS_SECTION_ID}
      name={name}
      configured={signedIn}
      current={signedIn ? (email ?? t('accounts.kiro.signedIn', 'Signed in')) : null}
      matches={match(email, signedIn ? status.loginMethod : null)}
      title={
        <span className="flex items-center gap-2">
          <AgentIcon agent="kiro" size={16} />
          {name}
        </span>
      }
      description={
        server
          ? t(
              'accounts.kiro.descriptionOn',
              'Shows the Kiro CLI sign-in that Kiro chats on {{server}} use.',
              { server }
            )
          : t('accounts.kiro.description', 'Shows the Kiro CLI sign-in that Kiro chats use.')
      }
      action={
        <a
          href={KIRO_CLI_DOCS_URL}
          target="_blank"
          onClick={openAppHttpLinkFromAnchor}
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
        >
          {t('accounts.kiro.docs', 'Kiro CLI docs')}
          <ExternalLink className="size-3" />
        </a>
      }
    >
      <div className="flex flex-wrap items-start gap-3 py-3">
        <ShieldCheck
          className={cn(
            'mt-0.5 size-4 shrink-0',
            signedIn ? 'text-foreground' : 'text-muted-foreground'
          )}
        />
        <div className="min-w-0 grow basis-44 space-y-1">
          <KiroAccountDetails
            read={read}
            server={server}
            remote={environmentId !== null}
            signInCommand={signInCommand}
            t={t}
          />
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {status?.state === 'signedOut' ? (
            <Button size="xs" disabled={opening || loading} onClick={() => signIn()}>
              {opening ? <LoadingSpinner className="size-3" /> : <LogIn className="size-3" />}
              {t('accounts.kiro.signIn', 'Sign in')}
            </Button>
          ) : null}
          <Button variant="outline" size="xs" disabled={loading} onClick={refresh}>
            {loading && read ? (
              <LoadingSpinner className="size-3" />
            ) : (
              <RefreshCw className="size-3" />
            )}
            {t('accounts.kiro.refresh', 'Refresh')}
          </Button>
        </div>
      </div>
    </AccountProvider>
  )
}
