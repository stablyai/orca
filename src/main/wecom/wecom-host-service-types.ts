// What the WeCom host needs from the app: its bots, its own data folder, and a way to say "changed".
import type { ConversationChatHost } from '../external-conversations/external-conversation-chat'
import type { Bot } from '../../shared/bot-types'
import type { ConnectorWeComBotStatus } from '../../shared/connector-bot-wecom-contract'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import type { WeComCredentialStore } from './wecom-credential-store'
import type { WeComStateStore } from './wecom-state-store'

/**
 * One host per BotID, and one BotID per host: the platform keeps a single long connection per AI
 * bot, so a second host that subscribes takes the connection away from the first. The desktop,
 * `orca serve` and orcad each have their own data folder, so a BotID may be saved on only one of
 * them at a time; the other shows `taken_over` and stops competing instead of flapping.
 */
export type WeComHostServiceDeps = {
  userDataPath: string
  getBots: () => readonly Bot[]
  isEnabled?: () => boolean
  credentialStore?: WeComCredentialStore
  /** Dedupe trail and the reply bindings owed to callbacks; memory-only when absent. */
  stateStore?: WeComStateStore
  /** Where an admitted message runs; absent leaves frames routed but unable to start a turn. */
  chats?: ConversationChatHost
  seam?: () => ExternalConversationSeam | null
  host?: () => ExternalConversationHost
  /** Filled reply rows waiting for this host to answer them. */
  replyJournal?: () => ConnectorReplyJournal | null
  onStateChanged?: () => void
  removeBinding?: (botId: string, wecomBotId: string) => Promise<void>
  reconcileBinding?: (binding: {
    botId: string
    wecomBotId: string
    ownerWecomUserId?: string
    botName?: string
  }) => Promise<void>
  /** Writes the paired owner onto the bot's record, which the connector card reads. */
  onOwnerPaired?: (credential: {
    wecomBotId: string
    botId: string
    ownerWecomUserId: string
  }) => Promise<void>
  /** A private deployment's long-connection address (tests use a local one). */
  wsUrl?: string
  /** Tests shrink the SDK's backoff; production leaves the SDK's own 1s..30s. */
  reconnectBaseMs?: number
  /** How long a reply waits for the placeholder's receipt; production leaves the 1s budget. */
  placeholderWaitMs?: number
  heartbeatIntervalMs?: number
  now?: () => number
}

export type WeComHostStatus = ConnectorWeComBotStatus

export type WeComBotSignal = {
  wecomBotId: string
  botId: string
  state: ConnectorWeComBotStatus['connectionState']
  failureReason?: ConnectorWeComBotStatus['failureReason']
}
