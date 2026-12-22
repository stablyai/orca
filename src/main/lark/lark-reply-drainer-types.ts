import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import type { ReadSingleCardProgress } from './lark-single-card-progress'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkStateStore } from './lark-state-store'
import type { ClaimedLarkStatusCard } from './lark-status-cards'
import type { LarkSendOutcome } from './lark-send-permission'
export type LarkReplyDrainerDeps = {
  hasPrompt?: (externalId: string) => boolean
  getSingleCardBotId?: (appId: string) => string | undefined
  readSingleCardProgress?: ReadSingleCardProgress
  stateStore: LarkStateStore
  getClient: (appId: string) => LarkRestClient | null
  getInstallationId?: (appId: string) => string | undefined
  listConnectedAppIds: () => string[]
  getBotNameForApp: (appId: string) => string
  replyJournal?: () => ConnectorReplyJournal | null
  replyInThreadDisabled: Set<string>
  /** Claims the newest status card of the turn so the final reply can update it in place. */
  claimStatusCard?: (
    client: LarkRestClient,
    externalId: string,
    deliveryIds: readonly string[],
    answerDeliveryId: string,
    turnStartedAt?: number
  ) => Promise<ClaimedLarkStatusCard | undefined>
  /** Recalls the live status card of the turn that answers these delivery ids when no reply card is sent. */
  recallStatusCard: (
    client: LarkRestClient,
    externalId: string,
    deliveryIds: readonly string[]
  ) => Promise<void>
  /** Closes pre-restart persisted status cards whose deliveries are no longer in the reply journal. */
  sweepOrphanStatusCards?: (
    journal: ConnectorReplyJournal,
    client: LarkRestClient,
    appId: string
  ) => Promise<void>
  clearAckReactions?: (appId: string, messageIds: readonly string[]) => Promise<void>
  onSendOutcome?: (appId: string, outcome: LarkSendOutcome) => void
  onQuotaResume?: () => void
  retryBaseMs?: number
}

export type FilledRow = JournalConnectorReplyRow & {
  fill: NonNullable<JournalConnectorReplyRow['fill']>
}
