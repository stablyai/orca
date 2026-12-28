// What LarkBridge needs from its host.
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkRouter } from './lark-router'
import type { LarkSendOutcome } from './lark-send-permission'
import type { LarkStateStore } from './lark-state-store'
import type { LarkOwnerDmRoute } from './lark-owner-dm-route'
import type { LarkRoutedMessage } from './lark-router-types'

export type LarkBridgeDeps = {
  captureCardUpdatePermission?: (
    appId: string,
    actorOpenId: string,
    isGroup: boolean,
    wasOwner?: boolean
  ) => () => boolean
  resolveOwnerDm?: (routed: LarkRoutedMessage) => LarkOwnerDmRoute | null
  ownerDmReady?: (appId: string) => boolean
  connectionCurrent?: (appId: string) => boolean
  conversationAllowed?: (externalId: string) => boolean
  seam: () => ExternalConversationSeam | null
  host: () => ExternalConversationHost
  stateStore: LarkStateStore
  getClient: (appId: string) => LarkRestClient | null
  listConnectedAppIds: () => string[]
  getBotNameForApp: (appId: string) => string
  resolveLocalBotName?: (appId: string) => string | undefined
  /** Null for somebody whose name isn't known. */
  resolveActorName?: (appId: string, openId: string) => string | null
  getRouter: () => LarkRouter
  getInstallationId?: (appId: string) => string | undefined
  replyJournal?: () => ConnectorReplyJournal | null
  onSendOutcome?: (appId: string, outcome: LarkSendOutcome) => void
  now?: () => number
  patchThrottleMs?: number
  outboxRetryBaseMs?: number
  topicHistoryTimeoutMs?: number
}
