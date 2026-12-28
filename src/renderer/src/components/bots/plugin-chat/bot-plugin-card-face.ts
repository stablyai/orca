// What a plugin's chat app card says of the account's connection, and what the owner can do about it.
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { BotPluginView } from '@/lib/bot-plugin-state'
import type { BotPluginAccount } from '#shared/bot-types'
import type { ConnectorPluginAccount } from '#shared/connector-bot-plugin-contract'
import type { BotConnectorStatus } from '../connectors/bot-connector-row-parts'
import {
  connectorReconnectingStatus,
  localConnectorStartupStatus
} from '../connectors/bot-connector-status'

export const pluginNotRunning = (plugin: string, t: Translate): string =>
  t('bots.pluginChat.notRunning', 'The plugin {{plugin}} isn’t running.', { plugin })

export type PluginCardFace = {
  kind:
    | 'connected'
    | 'reconnecting'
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
    case 'waiting':
    case 'removing':
      return { kind: 'reconnecting', status: connectorReconnectingStatus(), live }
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
