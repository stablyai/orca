// Dependencies the Feishu/Lark host service takes from its installer.
import type { Bot } from '../../shared/bot-types'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import type { LarkCredentialStore } from './lark-credential-store'
import type { LarkStateStore } from './lark-state-store'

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
  outboxRetryBaseMs?: number
  onOwnerPaired?: (botId: string, appId: string, ownerOpenId: string) => Promise<void>
}
