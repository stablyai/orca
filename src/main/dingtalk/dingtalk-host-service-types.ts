// Dependencies and runtime state shapes of the DingTalk host service.
import type { Bot } from '../../shared/bot-types'
import type { DingTalkStreamFailureReason } from '../../shared/connector-bot-dingtalk-contract'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import type { DingTalkAppCredential, DingTalkCredentialStore } from './dingtalk-credential-store'
import type { DingTalkApiErrorRecord } from './dingtalk-http'
import type { DingTalkStateStore } from './dingtalk-state-store'
import type { DingTalkStreamHistoryEntry, DingTalkStreamManager } from './dingtalk-stream-manager'

export type DingTalkAppRuntimeState = Omit<
  DingTalkAppCredential,
  'clientSecret' | 'updatedAt' | 'installationId'
> & {
  streamState: ReturnType<DingTalkStreamManager['getConnectionState']>
  streamFailureReason?: DingTalkStreamFailureReason
  streamHistory: DingTalkStreamHistoryEntry[]
  apiErrors: DingTalkApiErrorRecord[]
  pairingCode?: string
  lastInboundMessageAt?: number
}

export type DingTalkHostServiceDeps = {
  userDataPath: string
  getBots: () => readonly Bot[]
  seam: () => ExternalConversationSeam | null
  host: () => ExternalConversationHost
  replyJournal?: () => ConnectorReplyJournal | null
  credentialStore?: DingTalkCredentialStore
  stateStore?: DingTalkStateStore
  isEnabled?: () => boolean
  /** Test override for api.dingtalk.com (REST + Stream gateway). */
  apiBaseUrl?: string
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  connectRetryBaseMs?: number
  failedRestartDelayMs?: number
  outboxRetryBaseMs?: number
  onOwnerPaired?: (
    botId: string,
    clientId: string,
    ownerStaffId: string,
    ownerName?: string
  ) => Promise<void>
  onStateChanged?: () => void
}
