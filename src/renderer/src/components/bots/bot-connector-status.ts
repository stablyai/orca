// Shared live-connection status descriptors for local connector cards (Lark, Telegram).
import { translate } from '@/i18n/i18n'
import type { BotConnectorStatus } from './bot-connector-row-parts'

export function connectorReconnectingStatus(): BotConnectorStatus {
  return {
    label: translate('bots.connector.reconnecting', 'Reconnecting…'),
    tone: 'neutral'
  }
}
