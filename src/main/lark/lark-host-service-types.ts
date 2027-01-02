// Dependencies the Feishu/Lark host service takes from its installer.
import type { Bot } from '../../shared/bot-types'
import type { LarkWsFailureReason } from '../../shared/connector-bot-lark-contract'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import type { LocalMessageTriggers } from '../local-connectors/message-triggers'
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
  overQuota?: boolean
  pairingCode?: string
  lastInboundMessageAt?: number
}

export type LarkOwnerPairedMetadata = {
  botName?: string
}

export type LarkHostServiceDeps = {
  userDataPath: string
  getBots: () => readonly Bot[]
  turnsAway?: (botId: string) => boolean
  /** Only asks: `turnsAway` also ends the move. */
  isMoving?: (botId: string) => boolean
  seam: () => ExternalConversationSeam | null
  host: () => ExternalConversationHost
  replyJournal?: () => ConnectorReplyJournal | null
  messageTriggers?: LocalMessageTriggers
  credentialStore?: LarkCredentialStore
  stateStore?: LarkStateStore
  isEnabled?: () => boolean
  domainOverride?: string
  now?: () => number
  connectRetryBaseMs?: number
  failedRestartDelayMs?: number
  outboxRetryBaseMs?: number
  quietMs?: number
  topicHistoryTimeoutMs?: number
  onOwnerPaired?: (
    botId: string,
    appId: string,
    ownerOpenId: string,
    metadata?: LarkOwnerPairedMetadata
  ) => Promise<void>
  onStateChanged?: () => void
}
