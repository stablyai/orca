import type { LarkRouter } from './lark-router'
import type { LarkSendOutcome } from './lark-send-permission'
import type { LarkRestClient } from './lark-rest-client'
// Dependencies the Feishu/Lark host service takes from its installer.
import type { ReadSingleCardProgress } from './lark-single-card-progress'
import type { Bot } from '../../shared/bot-types'
import type { LarkWsFailureReason } from '../../shared/connector-bot-lark-contract'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import type { LarkAppCredential, LarkCredentialStore } from './lark-credential-store'
import type { LarkApiErrorRecord } from './lark-rest-client'
import type { LarkStateStore } from './lark-state-store'
import type { LarkWsConnectionState, LarkWsHistoryEntry } from './lark-ws-manager'

export type LarkAppRuntimeState = Omit<
  LarkAppCredential,
  'appSecret' | 'updatedAt' | 'installationId'
> & {
  wsState: LarkWsConnectionState
  wsFailureReason?: LarkWsFailureReason
  wsFailureDetail?: string
  wsHistory: LarkWsHistoryEntry[]
  apiErrors: LarkApiErrorRecord[]
  pairingCode?: string
  lastInboundMessageAt?: number
}

export type LarkOwnerPairedMetadata = {
  botName?: string
}

export type LarkHostServiceDeps = {
  userDataPath: string
  getBots: () => readonly Bot[]
  seam: () => ExternalConversationSeam | null
  host: () => ExternalConversationHost
  replyJournal?: () => ConnectorReplyJournal | null
  credentialStore?: LarkCredentialStore
  stateStore?: LarkStateStore
  isEnabled?: () => boolean
  domainOverride?: string
  now?: () => number
  connectRetryBaseMs?: number
  failedRestartDelayMs?: number
  outboxRetryBaseMs?: number
  readSingleCardProgress?: ReadSingleCardProgress
  topicHistoryTimeoutMs?: number
  onOwnerPaired?: (
    botId: string,
    appId: string,
    ownerOpenId: string,
    metadata?: LarkOwnerPairedMetadata
  ) => Promise<void>
  onStateChanged?: () => void
}

export type LarkBridgeDeps = {
  seam: () => ExternalConversationSeam | null
  host: () => ExternalConversationHost
  stateStore: LarkStateStore
  getClient: (appId: string) => LarkRestClient | null
  getInstallationId?: (appId: string) => string | undefined
  listConnectedAppIds: () => string[]
  getBotNameForApp: (appId: string) => string
  resolveLocalBotName?: (appId: string) => string | undefined
  resolveActorName?: (appId: string, openId: string) => string
  getRouter: () => LarkRouter
  replyJournal?: () => ConnectorReplyJournal | null
  onSendOutcome?: (appId: string, outcome: LarkSendOutcome) => void
  now?: () => number
  patchThrottleMs?: number
  outboxRetryBaseMs?: number
  getSingleCardBotId?: (appId: string) => string | undefined
  readSingleCardProgress?: ReadSingleCardProgress
  topicHistoryTimeoutMs?: number
}
