// What the Feishu/Lark reply drainer reads and calls.
import type { JournalConnectorReplyRow } from '#shared/agent-session/journal/journal-connector-reply'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { LarkBackgroundWork } from './lark-group-stream'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkSendOutcome } from './lark-send-permission'
import type { LarkStateStore } from './lark-state-store'
import type { ClaimedLarkStatusCard } from './lark-status-cards'

export type LarkReplyDrainerDeps = {
  stateStore: LarkStateStore
  getClient: (appId: string) => LarkRestClient | null
  listConnectedAppIds: () => string[]
  getBotNameForApp: (appId: string) => string
  getBotIdForApp?: (appId: string) => string | undefined
  getInstallationId?: (appId: string) => string | undefined
  replyJournal?: () => ConnectorReplyJournal | null
  replyInThreadDisabled: Set<string>
  /** Claims the newest status card of the turn so the final reply can update it in place. */
  claimStatusCard?: (
    client: LarkRestClient,
    externalId: string,
    deliveryIds: readonly string[],
    answerDeliveryId: string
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
  isBusy?: (externalId: string) => boolean
  /** Whether a silent turn's end is still to be told, and with it whether it left work running. */
  awaitsEnd?: (row: JournalConnectorReplyRow) => boolean
  /** Whether the conversation's work goes on without a word about it yet. */
  work?: Pick<LarkBackgroundWork, 'isUntold' | 'told'>
  retryBaseMs?: number
}
