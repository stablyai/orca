import type { Bot } from '#shared/bot-types'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import type { TelegramBotApiClient } from './telegram-bot-api'
import type { TelegramStateStore } from './telegram-state-store'

export type TelegramBridgeDeps = {
  seam: () => ExternalConversationSeam | null
  host: () => ExternalConversationHost
  stateStore: TelegramStateStore
  getClient: (id: string) => TelegramBotApiClient | null
  listConnectedBotIds: () => string[]
  getBotForTelegramId: (id: string) => Bot | null
  getOwnerUserId?: (id: string) => string | undefined
  getInstallationId?: (id: string) => string | undefined
  replyJournal?: () => ConnectorReplyJournal | null
  now?: () => number
  statusThrottleMs?: number
}
