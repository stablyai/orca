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
import { useBotHostPagesOpen } from '@/lib/bots/hosts/bot-host-page'
import { botLinearCalls } from '@/lib/bot-connector-host-calls'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import {
  connectAnotherAccount,
  useConnectorConnect
} from '@/lib/bots/connectors/connector-connect-state'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { refreshBotLinear, useBotLinear } from '@/lib/bots/connectors/bot-linear-state'
import type { ConnectorLinearWorkspace } from '#shared/connector-bot-linear-contract'
import { BOT_SLACK_DESKTOP_ERRORS } from '#shared/connector-bot-slack-contract'
import { OrcaCloudSignInLine } from '../connectors/orca-cloud-sign-in'
import { useOrcaCloudSignedOut } from '../connectors/orca-cloud-signed-out'
import { ConnectorDefaultBotPicker } from '../connectors/ConnectorDefaultBotPicker'
import { botLinearErrorMessage, linearWorkspaceLabel } from './bot-linear-copy'

function DefaultBotPicker({
  hostId,
  workspace
}: {
  hostId: ExecutionHostId
  workspace: ConnectorLinearWorkspace
}): React.JSX.Element {
  const t = useTranslate()
  const hostName = useBotHostLabel(hostId)
  // The host's account, so only its own bots.
  const onLinear = useHostBots(hostId).filter(
    (bot) => bot.linear?.workspaceId === workspace.workspaceId
  )
  const choose = async (botId: string | null): Promise<void> => {
    const result = await botLinearCalls(hostId).setDefaultBot({
      workspaceId: workspace.workspaceId,
      botId
    })
    if (!result.ok) {
      toast.error(botLinearErrorMessage(result.error, hostName))
    }
    await refreshBotLinear(hostId)
  }

  return (
    <ConnectorDefaultBotPicker
      bots={onLinear}
      defaultBotId={workspace.defaultBotId}
      ariaLabel={t('bots.linear.account.defaultBot', 'Default bot for my requests')}
      onChoose={choose}
    />
  )
}

/**
 * Settings › Bots › Linear: the Linear accounts a host's Orca account is linked as, and each one's
 * default bot. `hostName` names a paired server; null is this computer.
 */
export function LinearAccountSettings({
  hostId,
  hostName
}: {
  hostId: ExecutionHostId
  hostName: string | null
}): React.JSX.Element | null {
  const t = useTranslate()
  const view = useBotLinear(hostId)
  const signedOut = useOrcaCloudSignedOut(hostId)
  const connect = useConnectorConnect(hostId, 'linear')
  const pagesOpen = useBotHostPagesOpen(hostId)

  const unlink = async (workspaceId: string): Promise<void> => {
    const result = await botLinearCalls(hostId).unlink({ workspaceId })
    if (!result.ok) {
      toast.error(botLinearErrorMessage(result.error, hostName))
    }
    await refreshBotLinear(hostId)
  }
  // A wrong user is fixed by signing in again as the right one; its sign-in replaces the link.
  const reconnect = (workspaceId: string): void =>
    void connectAnotherAccount(hostId, 'linear', () =>
      botLinearCalls(hostId).unlink({ workspaceId })
    )

  // Until the cloud has Linear, the Connectors list says "Coming soon".
  if (view.status === 'off' || view.status === 'loading') {
    return null
  }
  const header = (
    <SettingsSubsectionHeader
      title={t('bots.linear.account.title', 'Linear')}
      description={
        hostName
          ? t(
              'bots.linear.account.descriptionOnHost',
              'The Linear user {{host}}’s bots act as and are owned by. {{host}} keeps its sign-in.',
              { host: hostName }
            )
          : t(
              'bots.linear.account.description',
              'Your Linear account in each workspace, so Linear knows your requests are yours.'
            )
      }
    />
  )
  if (signedOut && view.status === 'failed' && view.error === BOT_SLACK_DESKTOP_ERRORS.signedOut) {
    return (
      <section className={SETTINGS_GROUP_BLOCK_CLASS}>
        {header}
        <OrcaCloudSignInLine text={botLinearErrorMessage(view.error, hostName)} />
      </section>
    )
  }
  if (view.status === 'failed') {
    return (
      <section className={SETTINGS_GROUP_BLOCK_CLASS}>
        {header}
        <div className="flex items-center gap-3">
          <p className="min-w-0 flex-1 text-xs text-muted-foreground">
            {botLinearErrorMessage(view.error, hostName)}
          </p>
          <Button size="sm" variant="outline" onClick={() => void refreshBotLinear(hostId)}>
            {t('bots.linear.setup.retry', 'Try again')}
          </Button>
        </div>
      </section>
    )
  }
  const { workspaces } = view.linear
  return (
    <section className={SETTINGS_GROUP_BLOCK_CLASS}>
      {header}
      {workspaces.length > 0 ? (
        <SettingsGroupInsetList
          rowCount={workspaces.length}
          label={t('bots.linear.account.title', 'Linear')}
        >
          {workspaces.map((workspace) => (
            <div
              key={workspace.workspaceId}
              className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2"
            >
              <div className="min-w-0 grow basis-40">
                <p className="truncate text-sm font-medium">
                  {linearWorkspaceLabel(workspace.name, workspace.urlKey)}
                </p>
                <p className="truncate text-xs text-muted-foreground">
                  {t('bots.linear.account.linkedAs', 'Linked as {{name}}', {
                    name: workspace.userName || workspace.userId
                  })}
                </p>
              </div>
              <DefaultBotPicker hostId={hostId} workspace={workspace} />
              {isPairedWebClientWindow() || !pagesOpen ? null : (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={connect.status === 'waiting'}
                  onClick={() => reconnect(workspace.workspaceId)}
                >
                  {t('bots.linear.account.reconnect', 'Reconnect')}
                </Button>
              )}
              <Button size="sm" variant="ghost" onClick={() => void unlink(workspace.workspaceId)}>
                {t('bots.linear.account.unlink', 'Unlink')}
              </Button>
            </div>
          ))}
        </SettingsGroupInsetList>
      ) : null}
      {connect.status === 'failed' ? (
        <p role="alert" className="text-xs text-destructive">
          {botLinearErrorMessage(connect.error, hostName)}
        </p>
      ) : null}
      <p className="text-xs text-muted-foreground">
        {isPairedWebClientWindow()
          ? t(
              'bots.linear.account.linkFromApp',
              'Link Linear from Orca on a computer paired to {{host}}.',
              { host: hostName ?? '' }
            )
          : t(
              'bots.linear.account.linkHelp',
              'To link your Linear account, or move it here from another Orca account, connect Linear from a bot’s Connectors.'
            )}
      </p>
    </section>
  )
}
