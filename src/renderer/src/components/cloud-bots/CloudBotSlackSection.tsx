// A cloud bot's Slack: its app in each workspace, the install while Slack waits for it, and the
// channels it listens in. Connecting a workspace pastes a Slack configuration token into Orca Cloud
// (the caller's own grant); the bot's app is then made there and installed through Slack's page.
import React, { useState } from 'react'
import { SlackIcon } from '@/components/icons/SlackIcon'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { InlineError } from '@/components/ui/inline-error'
import { Skeleton } from '@/components/ui/skeleton'
import { useTranslate } from '@/i18n/use-translate'
import type { RouteView } from '../../../../shared/cloud-bots/cloud-bots-wire'
import type { CloudBotsValue } from '../../../../shared/cloud-bots-ipc/cloud-bots-ipc-contract'
import { SettingsInsetGroup, SettingsInsetRow } from '../bots/settings-view/BotSettingsRows'
import { SlackConfigTokenForm } from '../bots/slack/SlackConfigTokenForm'
import { cloudBotsFailureCopy } from './cloud-bots-call'
import { slackRouteOf, type CloudBotSlackRoute } from './cloud-bot-slack'
import { CloudBotSlackChannels } from './CloudBotSlackChannels'
import { CloudBotSlackLinkFoot } from './CloudBotSlackLinkFoot'
import { useCloudBotSlack, type CloudBotSlack } from './use-cloud-bot-slack'

type SlackApp = CloudBotsValue<'listSlackApps'>['apps'][number]

function appDetail(
  app: SlackApp,
  route: CloudBotSlackRoute | null,
  t: ReturnType<typeof useTranslate>
): string {
  if (!app.installed) {
    return app.expiresAt !== null
      ? t('cloudBots.slack.waitingInstall', 'Waiting for you to install it in Slack')
      : t('cloudBots.slack.notInstalled', 'Not installed yet')
  }
  if (!route || !route.enabled) {
    return t('cloudBots.slack.notListening', 'Installed, not listening in any channel')
  }
  return t('cloudBots.slack.listening', 'Listening in {{count}} channels', {
    count: route.channelIds.length,
    defaultValue_one: 'Listening in {{count}} channel'
  })
}

function SlackAppRow({
  botId,
  app,
  route,
  slack
}: {
  botId: string
  app: SlackApp
  route: CloudBotSlackRoute | null
  slack: CloudBotSlack
}): React.JSX.Element {
  const t = useTranslate()
  const [editing, setEditing] = useState(false)
  const { appId } = app
  const installing = slack.pending.has(`slackApp:${app.teamId}`)
  const saving = slack.pending.has(`slackRoute:${app.teamId}`)
  const end = !app.installed ? (
    <Button
      type="button"
      variant="outline"
      size="xs"
      disabled={installing}
      onClick={() => slack.install(app.teamId)}
    >
      {app.expiresAt !== null
        ? t('cloudBots.slack.openInstall', 'Open Slack again')
        : t('cloudBots.slack.install', 'Install in Slack')}
    </Button>
  ) : editing ? undefined : (
    <div className="flex gap-1.5">
      {route?.enabled ? (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          disabled={saving}
          onClick={() => slack.stopListening(app.teamId)}
        >
          {t('cloudBots.slack.stop', 'Stop listening')}
        </Button>
      ) : null}
      <Button type="button" variant="outline" size="xs" onClick={() => setEditing(true)}>
        {t('cloudBots.slack.channels', 'Channels')}
      </Button>
    </div>
  )
  return (
    <>
      <SettingsInsetRow
        icon={<SlackIcon />}
        title={
          app.teamName?.trim() ||
          t('cloudBots.slack.workspace', 'Slack workspace {{teamId}}', { teamId: app.teamId })
        }
        detail={appDetail(app, route, t)}
        end={end}
      />
      {editing && app.installed && appId ? (
        <CloudBotSlackChannels
          botId={botId}
          teamId={app.teamId}
          selected={route?.enabled ? route.channelIds : []}
          saving={saving}
          onSave={(channelIds) => slack.saveChannels({ teamId: app.teamId, appId, channelIds })}
          onCancel={() => setEditing(false)}
        />
      ) : null}
    </>
  )
}

export function CloudBotSlackConnectDialog({
  slack
}: {
  slack: Pick<CloudBotSlack, 'connect' | 'closeConnect' | 'submitToken'>
}): React.JSX.Element {
  const t = useTranslate()
  const { connect } = slack
  return (
    <Dialog open={connect.open} onOpenChange={(open) => (open ? undefined : slack.closeConnect())}>
      <DialogContent size="form">
        <DialogHeader>
          <DialogTitle>
            {connect.reconnectTeamId
              ? t('cloudBots.slack.reconnectTitle', 'Connect Slack again')
              : t('cloudBots.slack.connectTitle', 'Connect a Slack workspace')}
          </DialogTitle>
          <DialogDescription>
            {connect.reconnectTeamId
              ? t(
                  'cloudBots.slack.reconnectBody',
                  'Orca Cloud needs a new configuration token from you to make this bot’s app in workspace {{teamId}}.',
                  { teamId: connect.reconnectTeamId }
                )
              : t(
                  'cloudBots.slack.connectBody',
                  'Orca Cloud makes this bot its own Slack app with a configuration token from you, then Slack asks you to install it.'
                )}
          </DialogDescription>
        </DialogHeader>
        <SlackConfigTokenForm
          submitLabel={t('cloudBots.slack.connect', 'Connect')}
          busy={connect.busy}
          error={connect.error}
          onSubmit={slack.submitToken}
          onCancel={slack.closeConnect}
          autoFocusField
        />
      </DialogContent>
    </Dialog>
  )
}

export function CloudBotSlackSection({
  botId,
  routes,
  slack
}: {
  botId: string
  routes: readonly RouteView[]
  slack: CloudBotSlack
}): React.JSX.Element | null {
  const t = useTranslate()
  const { apps } = slack
  if (slack.unavailable) {
    return null
  }
  return (
    <SettingsInsetGroup
      title={t('cloudBots.slack.title', 'Slack')}
      foot={<CloudBotSlackLinkFoot />}
    >
      {apps.state === 'loading' ? (
        <div className="px-3 py-3">
          <Skeleton className="h-8 w-full" />
        </div>
      ) : apps.state === 'error' ? (
        <div className="px-3 py-3">
          <InlineError
            title={t('cloudBots.slack.loadFailed', 'Couldn’t load this bot’s Slack apps.')}
            detail={cloudBotsFailureCopy(apps.failure, t)}
            retryLabel={t('cloudBots.retry', 'Retry')}
            onRetry={apps.reload}
          />
        </div>
      ) : (
        <>
          {apps.value.apps.map((app) => (
            <SlackAppRow
              key={app.teamId}
              botId={botId}
              app={app}
              route={slackRouteOf(routes, app.teamId)}
              slack={slack}
            />
          ))}
          <SettingsInsetRow
            icon={apps.value.apps.length === 0 ? <SlackIcon /> : undefined}
            title={
              apps.value.apps.length === 0
                ? t('cloudBots.slack.none', 'Not in Slack yet')
                : t('cloudBots.slack.another', 'Another workspace')
            }
            detail={
              apps.value.apps.length === 0
                ? t(
                    'cloudBots.slack.noneDetail',
                    'Connect a workspace so people can ask this bot in Slack'
                  )
                : undefined
            }
            end={
              <Button type="button" variant="outline" size="xs" onClick={slack.openConnect}>
                {t('cloudBots.slack.connectButton', 'Connect Slack')}
              </Button>
            }
          />
        </>
      )}
      <CloudBotSlackConnectDialog slack={slack} />
    </SettingsInsetGroup>
  )
}

/** The live section: mounted only for a caller holding `configure` on the bot. */
export function CloudBotSlackMount({
  botId,
  routes,
  reloadBot
}: {
  botId: string
  routes: readonly RouteView[]
  reloadBot: () => void
}): React.JSX.Element | null {
  const slack = useCloudBotSlack({ botId, routes, reloadBot })
  return <CloudBotSlackSection botId={botId} routes={routes} slack={slack} />
}
