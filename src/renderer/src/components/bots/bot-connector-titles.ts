import { translate } from '@/i18n/i18n'
import {
  botConnectorTitleLine,
  type BotConnectorTitle as SharedBotConnectorTitle
} from '../../../../shared/bots/bot-connector-titles'

/** A distinguishing address or ID stays visible even when the title is clamped. */
export type BotConnectorTitle = SharedBotConnectorTitle & { identifier?: string }

/** The text between service and name, also drawn as the end of the service part. */
export function botConnectorTitleSeparator(): string {
  return translate('bots.connector.titleSeparator', ' · ')
}

export function botConnectorTitleText(title: BotConnectorTitle): string {
  return botConnectorTitleLine(title, botConnectorTitleSeparator())
}
