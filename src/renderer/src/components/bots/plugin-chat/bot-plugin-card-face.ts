// What a plugin's chat app card says of the account's connection, and what the owner can do about it.
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { BotPluginView } from '@/lib/bot-plugin-state'
import type { Bot, BotPluginAccount } from '#shared/bot-types'
import type { ConnectorPluginAccount } from '#shared/connector-bot-plugin-contract'
import type { BotConnectorStatus } from '../connectors/bot-connector-row-parts'
import {
  connectorReconnectingStatus,
  localConnectorStartupStatus
} from '../connectors/bot-connector-status'

export const pluginNotRunning = (plugin: string, t: Translate): string =>
  t('bots.pluginChat.notRunning', 'The plugin {{plugin}} isn’t running.', { plugin })

/** The words of a plugin, marked as such wherever they are shown. */
export const pluginSays = (app: string, text: string, t: Translate): string =>
  t('bots.pluginChat.says', '{{app}} says: {{text}}', { app, text })

export const pluginUnreachable = (app: string, t: Translate): string =>
  t('bots.pluginChat.unreachable', 'Can’t connect to {{app}} right now. Orca keeps trying.', {
    app
  })

/** Setting it up again costs every saved login, so this stands before each way to do it. */
export const pluginLoginsUnreadable = (bot: Bot, host: string, t: Translate): string =>
  bot.shareViewer
    ? t(
        'bots.connector.credentialsUnreadableOwner',
        'Couldn’t read the saved credentials on {{host}}. The owner has to set it up again on that computer.',
        { host }
      )
    : t(
        'bots.pluginChat.credentialsUnreadable',
        'Couldn’t read the saved logins of plugins’ chat apps on {{host}}. They may have been saved by another copy of Orca. If you set it up again, all of them have to be entered again, for every agent on this computer.',
        { host }
      )

export type PluginCardFace = {
  kind:
    | 'connected'
    | 'reconnecting'
    | 'waiting'
    | 'unclaimed'
    | 'lost'
    | 'credentials-unreadable'
    | 'host-start-failed'
    | 'unknown'
    | Extract<
        ConnectorPluginAccount['state'],
        'plugin-stopped' | 'signed-out' | 'blocked' | 'other-bot'
      >
  status: BotConnectorStatus | null
  live: ConnectorPluginAccount | null
}

export function pluginCardFace(
  { id }: BotPluginAccount,
  botId: string,
  view: BotPluginView
): PluginCardFace {
  if (view.status !== 'ready') {
    return { kind: 'unknown', status: null, live: null }
  }
  if (view.failure) {
    return { ...localConnectorStartupStatus(view.failure), live: null }
  }
  const live = view.accounts.find((row) => row.id === id && row.botId === botId) ?? null
  const disconnected: BotConnectorStatus = {
    label: translate('bots.telegram.card.disconnected', 'Disconnected'),
    tone: 'attention'
  }
  if (!live) {
    return { kind: 'lost', status: disconnected, live }
  }
  switch (live.state) {
    case 'connecting':
    case 'removing':
      return { kind: 'reconnecting', status: connectorReconnectingStatus(), live }
    case 'waiting':
      return { kind: 'waiting', status: connectorReconnectingStatus(), live }
    case 'connected':
      return live.owner
        ? { kind: 'connected', status: null, live }
        : {
            kind: 'unclaimed',
            status: {
              label: translate(
                'bots.telegram.card.waitingForPairCode',
                'Waiting for the pair code'
              ),
              tone: 'attention'
            },
            live
          }
    case 'plugin-stopped':
    case 'signed-out':
    case 'blocked':
    case 'other-bot':
      return { kind: live.state, status: disconnected, live }
  }
}
