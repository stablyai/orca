// What LarkBridge needs from its host.
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkRouter } from './lark-router'
import type { LarkSendOutcome } from './lark-send-permission'
import type { LarkStateStore } from './lark-state-store'

export type LarkBridgeDeps = {
  seam: () => ExternalConversationSeam | null
  host: () => ExternalConversationHost
  stateStore: LarkStateStore
  getClient: (appId: string) => LarkRestClient | null
  listConnectedAppIds: () => string[]
  getBotNameForApp: (appId: string) => string
  getBotIdForApp?: (appId: string) => string | undefined
  resolveLocalBotName?: (appId: string) => string | undefined
  /** Non-null when the app requires a structured `@mention` for group-topic replies. */
  topicMentionNameForApp?: (appId: string) => string | null
  /** Null for somebody whose name isn't known. */
  resolveActorName?: (appId: string, openId: string) => string | null
  getRouter: () => LarkRouter
  getInstallationId?: (appId: string) => string | undefined
  replyJournal?: () => ConnectorReplyJournal | null
  onSendOutcome?: (appId: string, outcome: LarkSendOutcome) => void
  now?: () => number
  patchThrottleMs?: number
  quietMs?: number
  outboxRetryBaseMs?: number
  topicHistoryTimeoutMs?: number
}
