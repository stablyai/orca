// The sections every computer's group shows: its bots, connectors and Composio key.
import React from 'react'
import {
  ACCOUNT_CONNECTORS,
  type BotConnector,
  botsLinkSummary,
  useBotConnectorAvailable
} from '@/components/bots/bot-connectors'
import { BotHostSignInNotice } from '@/components/bots/BotConnectorsHostNotice'
import { ComposioKeyControl } from '@/components/bots/composio/ComposioKeyControl'
import { useComposioEventsHolder } from '@/components/bots/composio/composio-key-client'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { useGoogleHost } from '@/components/bots/google/google-connect-client'
import { slackWorkspaces } from '@/components/bots/slack/SlackWorkspacesSettings'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { useHostBots } from '@/lib/bot-catalog'
import { botHostTarget } from '@/lib/bot-hosts'
import { useAppStore } from '@/store'
import type { Bot } from '../../../../../shared/bot-types'
import { SettingsSubsectionHeader } from '../form-controls/SettingsFormControls'
import type { BotSettingsComputer } from './bot-settings-computers'
import { BotAvatar } from '@/components/bots/BotAvatar'
import { botAgentLabel } from '@/components/bots/bot-presentation'
import { openBotSettingsPage } from '@/components/bots/bot-settings-open'
import {
  SettingsInsetGroup,
  SettingsInsetRow
} from '@/components/bots/settings-view/BotSettingsRows'

function connectorSummary(
  id: BotConnector['id'],
  bots: readonly Bot[],
  googleConnected: boolean
): string {
  if (id === 'discord' || id === 'telegram' || id === 'lark') {
    return botsLinkSummary(bots, id)
  }
  const connected =
    id === 'linear'
      ? bots.some((bot) => bot.linear)
      : id === 'github'
        ? bots.some((bot) => bot.github)
        : id === 'google'
          ? googleConnected
          : slackWorkspaces(bots).length > 0
  if (connected) {
    return translate('settings.bots.slackConnected', 'Connected')
  }
  const empty: Partial<Record<BotConnector['id'], string>> = {
    linear: translate('settings.bots.noLinearBots', 'No bots on Linear yet'),
    github: translate('settings.bots.noGitHubBots', 'No bots on GitHub yet'),
    google: translate('settings.bots.googleNotConnected', 'Not connected yet')
  }
  return empty[id] ?? translate('settings.bots.noSlackWorkspaces', 'No Slack workspaces yet')
}

/** Where people can reach one computer's bots, and why not when its server isn't signed in. */
export function ComputerConnectors({
  computer
}: {
  computer: BotSettingsComputer
}): React.JSX.Element {
  const t = useTranslate()
  const bots = useHostBots(computer.hostId)
  const available = useBotConnectorAvailable(computer.hostId)
  const google = useGoogleHost(botHostTarget(computer.hostId))
  const googleConnected = google.status === 'ready' && google.google.accounts.length > 0
  return (
    <section className="space-y-3">
      <SettingsSubsectionHeader
        title={t('settings.bots.connectors', 'Connectors')}
        description={
          computer.local
            ? t('settings.bots.connectorsDescription', 'Where people can reach your bots.')
            : t('settings.bots.connectorsOnHost', 'Where people can reach the bots on {{host}}.', {
                host: computer.name
              })
        }
      />
      {computer.local ? null : (
        <BotHostSignInNotice hostId={computer.hostId} host={computer.name} />
      )}
      <ul className="divide-y divide-border rounded-md border border-border">
        {ACCOUNT_CONNECTORS.filter(
          (c) => (c.id !== 'telegram' && c.id !== 'lark') || available(c)
        ).map((connector) => (
          <li
            key={connector.id}
            aria-disabled={!available(connector)}
            className="flex items-center gap-3 px-3 py-2.5 text-sm aria-disabled:text-muted-foreground"
          >
            <connector.Icon className="size-4 shrink-0" />
            <span className="min-w-0 flex-1">{connector.label}</span>
            <span className="text-xs text-muted-foreground">
              {available(connector)
                ? connectorSummary(connector.id, bots, googleConnected)
                : t('settings.bots.comingSoon', 'Coming soon')}
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}

/** The computer's bots, each opening its settings in place of this list. */
export function ComputerBots({
  computer
}: {
  computer: BotSettingsComputer
}): React.JSX.Element | null {
  const t = useTranslate()
  const bots = useHostBots(computer.hostId)
  if (bots.length === 0) {
    return null
  }
  return (
    <SettingsInsetGroup title={t('settings.bots.title', 'Bots')}>
      {bots.map((bot) => (
        <SettingsInsetRow
          key={bot.id}
          icon={<BotAvatar bot={bot} className="size-6 rounded-md text-xs" />}
          title={bot.name}
          detail={[
            botAgentLabel(bot.agent),
            bot.paused
              ? t('bots.settingsPage.paused', 'Paused')
              : t('bots.settingsPage.active', 'Active')
          ].join(' · ')}
          onOpen={() => openBotSettingsPage(bot.id)}
        />
      ))}
    </SettingsInsetGroup>
  )
}

export function ComposioKeySection({
  computer,
  description
}: {
  computer: BotSettingsComputer
  description: string
}): React.JSX.Element {
  const t = useTranslate()
  const holder = useComposioEventsHolder(computer.hostId)
  const holderName = useAppStore((state) =>
    holder ? selectExecutionHostDisplayLabel(state, holder) : null
  )
  return (
    <section className="space-y-3">
      <SettingsSubsectionHeader
        title={t('settings.bots.composioKey', 'Composio key')}
        description={description}
      />
      <ComposioKeyControl hostId={computer.hostId} />
      {holder === null ? null : (
        <p role="status" className="text-xs text-muted-foreground">
          {t(
            'settings.bots.composioEventsElsewhere',
            'Composio events for this key go to {{holder}}. Use a separate key on {{host}}.',
            {
              holder:
                holderName ?? t('settings.bots.composioEventsAnotherComputer', 'another computer'),
              host: computer.name
            }
          )}
        </p>
      )}
    </section>
  )
}
