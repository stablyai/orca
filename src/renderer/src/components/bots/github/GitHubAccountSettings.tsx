import React from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { SettingsSubsectionHeader } from '@/components/settings/form-controls/SettingsFormControls'
import {
  SETTINGS_GROUP_BLOCK_CLASS,
  SettingsGroupInsetList
} from '@/components/settings/section-layout/SettingsGroup'
import { useTranslate } from '@/i18n/use-translate'
import { useBotHostLabel } from '../hosts/use-bot-host-label'
import { useHostBots } from '@/lib/bot-catalog'
import { botGitHubCalls } from '@/lib/bot-connector-host-calls'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import {
  startConnectorConnect,
  useConnectorConnect
} from '@/lib/bots/connectors/connector-connect-state'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import {
  awaitGitHubChange,
  refreshBotGitHub,
  useBotGitHub
} from '@/lib/bots/connectors/bot-github-state'
import { GITHUB_INSTALL_FOLLOW } from '@/lib/bots/connectors/bot-github-install-record'
import { useBotHostPagesOpen } from '@/lib/bots/hosts/bot-host-page'
import { openConnectorPageByDefault } from '@/lib/bots/connectors/connector-page-browser-open'
import { connectorBrowserChoices } from '@/lib/bots/connectors/connector-page-browser-policy'
import {
  type ConnectorGitHubLinkedAccount,
  gitHubLinkedAccounts
} from '#shared/connector-bot-github-contract'
import { STATUS_DOT_CLASSES } from '../connectors/bot-connector-row-parts'
import { BOT_SLACK_DESKTOP_ERRORS } from '#shared/connector-bot-slack-contract'
import { OrcaCloudSignInLine } from '../connectors/orca-cloud-sign-in'
import { useOrcaCloudSignedOut } from '../connectors/orca-cloud-signed-out'
import { ConnectorDefaultBotPicker } from '../connectors/ConnectorDefaultBotPicker'
import { ConnectorPageBrowserPicker } from '../connectors/ConnectorPageBrowserPicker'
import { botGitHubErrorMessage } from './bot-github-copy'

/** The default is one of the bots turned on for GitHub. */
function DefaultBotPicker({
  hostId,
  defaultBotId,
  userId
}: {
  hostId: ExecutionHostId
  defaultBotId: string | null
  /** The linked GitHub user whose default this is; none for an older cloud's one link. */
  userId: string | undefined
}): React.JSX.Element {
  const t = useTranslate()
  const hostName = useBotHostLabel(hostId)
  // The host's account, so only its own bots.
  const bots = useHostBots(hostId).filter((bot) => bot.github)
  const choose = async (botId: string | null): Promise<void> => {
    const result = await botGitHubCalls(hostId).setDefaultBot({ botId, userId })
    if (!result.ok) {
      toast.error(botGitHubErrorMessage(result.error, hostName))
    }
    await refreshBotGitHub(hostId)
  }

  return (
    <ConnectorDefaultBotPicker
      bots={bots}
      defaultBotId={defaultBotId}
      ariaLabel={t('bots.github.account.defaultBot', 'Default bot for my requests')}
      askEachTimeLabel={t('bots.github.account.askEachTime', 'Ask which bot')}
      otherComputerLabel={t('bots.github.account.otherComputer', 'A bot on another computer')}
      onChoose={choose}
    />
  )
}

/** One linked GitHub user: its default agent, or the install it lacks, and Reconnect and Unlink. */
function GitHubLoginRow({
  hostId,
  hostName,
  login,
  userId,
  installUrl
}: {
  hostId: ExecutionHostId
  hostName: string | null
  login: ConnectorGitHubLinkedAccount
  /** Sent to the cloud only when it links several users; an older one has just this one. */
  userId: string | undefined
  /** Set when this user sees no installation of the Orca app. */
  installUrl: string | null
}): React.JSX.Element {
  const t = useTranslate()
  const pagesOpen = useBotHostPagesOpen(hostId)
  const bots = useHostBots(hostId)
  const bot = bots.find(({ id }) => id === login.defaultBotId) ?? bots[0]
  const followInstall = (): void => {
    awaitGitHubChange(hostId, undefined, GITHUB_INSTALL_FOLLOW)
  }
  const finishLabel = t('bots.github.connection.finishSetup', 'Finish setup')

  const unlink = async (): Promise<void> => {
    const result = await botGitHubCalls(hostId).unlink({ userId })
    if (!result.ok) {
      toast.error(botGitHubErrorMessage(result.error, hostName))
    }
    await refreshBotGitHub(hostId)
  }
  // Never unlinks: the same user is refreshed, another one joins the list. Pressing again restarts it.
  const reconnect = (): void =>
    void startConnectorConnect(hostId, 'github', { switchAccount: true })

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2">
      <div className="min-w-0 grow basis-40">
        <p className="truncate text-sm font-medium">
          {t('bots.github.account.linkedAs', 'Linked as {{login}}', { login: login.login })}
        </p>
        {installUrl ? (
          <p className="flex items-center gap-1.5 truncate text-xs text-muted-foreground">
            <span className={STATUS_DOT_CLASSES.attention} aria-hidden />
            {t('settings.bots.githubStatus.notInstalled', 'Orca not installed')}
          </p>
        ) : (
          <p className="truncate text-xs text-muted-foreground">
            {hostName
              ? t('bots.github.account.linkedOnHost', 'Linked to {{host}}’s Orca account', {
                  host: hostName
                })
              : t('bots.github.account.linked', 'Linked to this Orca account')}
          </p>
        )}
      </div>
      {!installUrl ? (
        <DefaultBotPicker hostId={hostId} defaultBotId={login.defaultBotId} userId={userId} />
      ) : bot ? (
        <ConnectorPageBrowserPicker
          bot={bot}
          url={installUrl}
          service="GitHub"
          label={finishLabel}
          choices={connectorBrowserChoices('cloud', { hostId })}
          keepViewForForeignHome
          size="sm"
          className="w-auto shrink-0"
          onOpened={followInstall}
        />
      ) : pagesOpen ? (
        <Button
          size="sm"
          variant="outline"
          onClick={async () => {
            if (await openConnectorPageByDefault('cloud', null, installUrl)) {
              followInstall()
            }
          }}
        >
          {finishLabel}
        </Button>
      ) : null}
      {isPairedWebClientWindow() || !pagesOpen ? null : (
        <Button size="sm" variant="outline" onClick={reconnect}>
          {t('bots.github.account.reconnect', 'Reconnect')}
        </Button>
      )}
      <Button size="sm" variant="ghost" onClick={() => void unlink()}>
        {t('bots.github.account.unlink', 'Unlink')}
      </Button>
    </div>
  )
}

/**
 * Settings › GitHub: the GitHub users a host's Orca account is linked as, each with its default
 * agent. `hostName` names a paired server; null is this computer.
 */
export function GitHubAccountSettings({
  hostId,
  hostName
}: {
  hostId: ExecutionHostId
  hostName: string | null
}): React.JSX.Element | null {
  const t = useTranslate()
  const view = useBotGitHub(hostId)
  const signedOut = useOrcaCloudSignedOut(hostId)
  const connect = useConnectorConnect(hostId, 'github')

  // Until the cloud has GitHub, the Connectors list says "Coming soon".
  if (view.status === 'off' || view.status === 'loading') {
    return null
  }
  const logins = view.status === 'ready' ? gitHubLinkedAccounts(view.github) : []
  const several = logins.length > 1
  const header = (
    <SettingsSubsectionHeader
      title={t('bots.github.account.title', 'GitHub')}
      description={
        hostName
          ? several
            ? t(
                'bots.github.account.descriptionOnHostPlural',
                'The GitHub users {{host}}’s bots work as and are owned by.',
                { host: hostName }
              )
            : t(
                'bots.github.account.descriptionOnHost',
                'The GitHub user {{host}}’s bots work as and are owned by.',
                { host: hostName }
              )
          : several
            ? t(
                'bots.github.account.descriptionPlural',
                'Your GitHub accounts, so your bots know which comments are yours.'
              )
            : t(
                'bots.github.account.description',
                'Your GitHub account, so your bots know which comments are yours.'
              )
      }
    />
  )
  if (signedOut && view.status === 'failed' && view.error === BOT_SLACK_DESKTOP_ERRORS.signedOut) {
    return (
      <section className={SETTINGS_GROUP_BLOCK_CLASS}>
        {header}
        <OrcaCloudSignInLine text={botGitHubErrorMessage(view.error, hostName)} />
      </section>
    )
  }
  if (view.status === 'failed') {
    return (
      <section className={SETTINGS_GROUP_BLOCK_CLASS}>
        {header}
        <div className="flex items-center gap-3">
          <p className="min-w-0 flex-1 text-xs text-muted-foreground">
            {botGitHubErrorMessage(view.error, hostName)}
          </p>
          <Button size="sm" variant="outline" onClick={() => void refreshBotGitHub(hostId)}>
            {t('bots.github.setup.retry', 'Try again')}
          </Button>
        </div>
      </section>
    )
  }
  const { accounts, installUrl } = view.github
  return (
    <section className={SETTINGS_GROUP_BLOCK_CLASS}>
      {header}
      {logins.length > 0 ? (
        <SettingsGroupInsetList
          rowCount={logins.length}
          label={t('bots.github.account.title', 'GitHub')}
        >
          {logins.map((login) => (
            <GitHubLoginRow
              key={login.userId}
              hostId={hostId}
              hostName={hostName}
              login={login}
              userId={accounts ? login.userId : undefined}
              installUrl={login.installations.length === 0 ? installUrl : null}
            />
          ))}
        </SettingsGroupInsetList>
      ) : (
        <p className="text-xs text-muted-foreground">
          {isPairedWebClientWindow()
            ? t(
                'bots.github.account.linkFromApp',
                'Link GitHub from Orca on a computer paired to {{host}}.',
                { host: hostName ?? '' }
              )
            : t(
                'bots.github.account.unlinked',
                'Add GitHub from a bot’s Connectors to link your account.'
              )}
        </p>
      )}
      {connect.status === 'failed' ? (
        <p role="alert" className="text-xs text-destructive">
          {botGitHubErrorMessage(connect.error, hostName)}
        </p>
      ) : null}
    </section>
  )
}
