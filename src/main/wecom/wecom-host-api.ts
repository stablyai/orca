// Public contract of WeComHostService consumed by RPC, CLI actions, outbound-files, owner posts and host install.
import type { Bot } from '#shared/bot-types'
import type {
  ConnectorWeComBotStatus,
  ConnectorWeComConnectResult
} from '#shared/connector-bot-wecom-contract'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import type { OutboundFileItem, OutboundFileSendResult } from '../local-connectors/outbound-files'
import type { OwnerPlaceTarget } from '../local-connectors/admission'
import type { LocalMessageTriggers } from '../local-connectors/message-triggers'
import type {
  WeComCredentialStore,
  WeComBotCredential,
  WeComBotCredentialInput
} from './wecom-credential-store'
import type { WeComTransportFactory } from './wecom-transport'

export type WeComHostDeps = {
  userDataPath?: string
  credentialStore?: WeComCredentialStore
  getBots: () => Bot[]
  updateBot: (botId: string, updater: (saved: Bot) => Partial<Bot>) => Promise<unknown>
  seam: () => ExternalConversationSeam | null
  host: () => ExternalConversationHost
  messageTriggers?: LocalMessageTriggers
  replyJournal?: () => ConnectorReplyJournal | null
  onStateChanged?: () => void
  onOwnerPaired?: (botId: string, botWid: string, ownerUserId: string) => Promise<void>
  isEnabled?: () => boolean
  transportFactory?: WeComTransportFactory
  now?: () => number
}

/** Structural interface so shared modules type-check against the contract without depending on internals. */
export type WeComHostApi = {
  readonly credentialStore: WeComCredentialStore
  start(): Promise<void>
  stop(): void
  attachBot(cred: WeComBotCredentialInput): Promise<ConnectorWeComBotStatus>
  detachBot(botWid: string): Promise<void>
  /** Stops the transport without deleting credentials, reply progress or owed outbox rows. */
  disconnectTransport?(botWid: string): Promise<void>
  getCredential(botWid: string): Promise<WeComBotCredential | null>
  listBotStates(): Promise<ConnectorWeComBotStatus[]>
  connectWithCredentials(
    input: {
      botId: string
      botWid: string
      secret: string
      wsUrl?: string
      replaceBotWid?: string
    },
    opts?: { shouldProceed?: () => boolean }
  ): Promise<ConnectorWeComConnectResult>
  completePairing(
    botWid: string
  ): Promise<{ paired: true; status: ConnectorWeComBotStatus } | { paired: false }>
  claimState(botWid: string): Promise<{ code?: string; bot?: ConnectorWeComBotStatus }>
  retry(botWid: string): Promise<void>
  forgetBot(botId: string): Promise<void>
  disconnectForBot(botId: string, botWid: string): Promise<void>
  findPeople(
    botWid: string,
    query: string
  ): Promise<{
    people: { userId: string; name: string }[]
    groups: { chatId: string; name: string }[]
  }>
  ownerPlace(botId: string): Promise<OwnerPlaceTarget | null>
  repliesFilled(): void
  diagnostics(botWid: string): Promise<Record<string, unknown>>
  bridge: {
    sendFiles(
      externalId: string,
      replyId: string,
      files: readonly OutboundFileItem[]
    ): Promise<OutboundFileSendResult>
  }
}
