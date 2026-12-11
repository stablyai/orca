import type { RecipientQueueSummary } from '../../../../../../shared/orchestration/mailbox/recipient-queue-summary'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { structuredMailboxCustody } from '../../../../orchestration/mailbox/routing/structured-session-mail-target'
import { getStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { structuredAgentSessionSendBlock } from '../../../../../native-chat/agent-session-wire/operations/structured-agent-session-send-preparation'
import { readStructuredMailAdmitFacts } from '../../../../orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host'
import {
  describeMailboxDeliveryHold,
  readMailboxDeliveryState,
  type ChatMailAdmitFacts,
  type MailboxDeliveryHold
} from '../../../../orchestration/mailbox/delivery-hold/mailbox-delivery-hold'
import {
  armStrandedDispatchMail,
  listActiveDispatchesWithUnreadMail
} from '../../../../orchestration/workers/reports/unread-worker-mail-bounce'
import type { SendRecipientWarning } from './recipient-routing'
import {
  buildRecipientBacklogWarning,
  isBotSessionMailbox,
  mailboxOfSentReceipt,
  mergeSendWarnings,
  readQueueStatsSafely,
  toRecipientQueueSummary,
  type QueueTelemetryRuntime
} from './send-recipient-queue-telemetry'

const isScheduledUsageLimit = (hold: MailboxDeliveryHold | undefined) =>
  hold?.kind === 'failed-turn' && hold.usageLimit?.state === 'scheduled'

type HoldRuntime = Pick<
  OrcaRuntimeService,
  'readTerminalMailHold' | 'getTerminalOrchestrationCliTarget'
> &
  Partial<
    Pick<OrcaRuntimeService, 'readSleepingMailHold' | 'notifyMessageArrived' | 'getOrchestrationDb'>
  > &
  QueueTelemetryRuntime

/** The receipt line for mail the delivery gate would hold right now; null when it would deliver.
 *  Never throws: the mail is already stored, so a failed read must not fail the send. */
export async function sendDeliveryHoldWarning(
  runtime: HoldRuntime,
  db: OrchestrationDb,
  recipient: string
): Promise<SendRecipientWarning | null> {
  try {
    return (await readDeliveryHoldAndTurnState(runtime, db, recipient)).holdWarning
  } catch (error) {
    console.warn('[orchestration] delivery hold read failed', recipient, error)
    return null
  }
}

async function readDeliveryHoldAndTurnState(
  runtime: HoldRuntime,
  db: OrchestrationDb,
  recipient: string,
  readChatAdmit = readStructuredMailAdmitFacts,
  signal?: AbortSignal
): Promise<{
  hold?: MailboxDeliveryHold
  holdWarning: SendRecipientWarning | null
  turnRunning?: boolean
}> {
  if (signal?.aborted) {
    return { holdWarning: null }
  }
  if (recipient.startsWith('dispatch:')) {
    const dispatch = db.getDispatchContextById(recipient.slice('dispatch:'.length))
    // Mail to a Dispatch not running now follows its Task, not a terminal's note.
    if (dispatch?.status !== 'dispatched') {
      return { holdWarning: null }
    }
  }
  const sleeping = await runtime.readSleepingMailHold?.(recipient)
  if (signal?.aborted) {
    return { holdWarning: null }
  }
  if (sleeping) {
    return {
      hold: sleeping,
      holdWarning: toDeliveryHoldWarning(runtime, recipient, sleeping)
    }
  }
  const state = await readMailboxDeliveryState(recipient, {
    chatSessionFor: (mailbox) => {
      const custody = structuredMailboxCustody(mailbox, db)
      return typeof custody === 'object' ? custody.sessionId : null
    },
    readChatAdmit,
    readTerminalHold: (mailbox) => runtime.readTerminalMailHold(mailbox)
  })
  return {
    ...(state.hold ? { hold: state.hold } : {}),
    holdWarning: state.hold ? toDeliveryHoldWarning(runtime, recipient, state.hold) : null,
    ...(state.turnRunning !== undefined ? { turnRunning: state.turnRunning } : {})
  }
}

function toDeliveryHoldWarning(
  runtime: HoldRuntime,
  recipient: string,
  hold: MailboxDeliveryHold
): SendRecipientWarning {
  return {
    code: 'recipient_delivery_held',
    recipient,
    message: describeMailboxDeliveryHold(
      recipient,
      hold,
      // The receiver runs the command, so name the CLI its own terminal resolves.
      hold.kind === 'unverified'
        ? runtime.getTerminalOrchestrationCliTarget(hold.terminal).cliCommand
        : undefined
    )
  }
}

/** A stored send's receipt with hold and queue telemetry added. A message a waiting
 *  `check --wait` took is read by that call, so no hold or queue backlog applies to it. */
export async function withDeliveryHoldWarning<T>(
  sent: T,
  runtime: HoldRuntime,
  db: OrchestrationDb,
  recipient: string,
  takenByWaiter: boolean,
  options?: { botRecipient?: boolean }
): Promise<T | (T & { recipientQueue?: RecipientQueueSummary; warnings?: unknown[] })> {
  if (
    takenByWaiter ||
    isLifecycleRejection(sent) ||
    isRecordedStatusNote(sent) ||
    typeof sent !== 'object' ||
    sent === null
  ) {
    return sent
  }
  let holdState: {
    hold?: MailboxDeliveryHold
    holdWarning: SendRecipientWarning | null
    turnRunning?: boolean
  } = { holdWarning: null }
  try {
    holdState = await readDeliveryHoldAndTurnState(runtime, db, recipient)
  } catch (error) {
    console.warn('[orchestration] delivery hold read failed', recipient, error)
  }
  if (holdState.holdWarning && !isScheduledUsageLimit(holdState.hold)) {
    const msg =
      'message' in sent && sent.message && typeof sent.message === 'object' ? sent.message : null
    const id = msg && 'id' in msg && typeof msg.id === 'string' ? msg.id : undefined
    armStrandedDispatchMailCheck(runtime, db, recipient, id)
  }
  const targetMailbox = mailboxOfSentReceipt(sent) ?? recipient
  const stats = readQueueStatsSafely(db, targetMailbox)
  const botRecipient =
    Boolean(options?.botRecipient) ||
    recipient.startsWith('bot:') ||
    isBotSessionMailbox(runtime, targetMailbox)
  const extraWarnings: SendRecipientWarning[] = []
  if (holdState.holdWarning) {
    extraWarnings.push(holdState.holdWarning)
  }
  const backlogWarning = stats
    ? buildRecipientBacklogWarning(recipient, stats, holdState.turnRunning, { botRecipient })
    : null
  if (backlogWarning) {
    extraWarnings.push(backlogWarning)
  }
  const withWarnings = mergeSendWarnings(sent, extraWarnings)
  return stats
    ? { ...withWarnings, recipientQueue: toRecipientQueueSummary(stats, holdState.turnRunning) }
    : withWarnings
}

// A refused lifecycle message is stored as a status rejection the receipt already reports; it is not
// the sender's mail waiting to be read, so no hold advice applies.
function isLifecycleRejection(sent: unknown): boolean {
  return (
    typeof sent === 'object' &&
    sent !== null &&
    'lifecycle' in sent &&
    typeof sent.lifecycle === 'object' &&
    sent.lifecycle !== null &&
    'action' in sent.lifecycle &&
    sent.lifecycle.action === 'rejected'
  )
}

function isRecordedStatusNote(sent: unknown): boolean {
  return typeof sent === 'object' && sent !== null && 'recorded' in sent
}

/** A paired server's worker: this Orca sees only that the relay took the mail. */
export function relayedDeliveryUnknownWarning(recipient: string): SendRecipientWarning {
  return {
    code: 'recipient_delivery_unknown',
    recipient,
    message: `Accepted for relay to the server running ${recipient}; its delivery state is unknown here.`
  }
}

function readPublishedChatMailAdmitFacts(sessionId: string): ChatMailAdmitFacts {
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return { attached: false }
  }
  const block = structuredAgentSessionSendBlock(host.deps.store.getRecord(sessionId))
  const work = host.publishedWork(sessionId)
  const summary = host.readStatusSummary(sessionId)
  const turnRunning = work ? work.activeTurn !== null : summary?.status === 'working'
  const ul = summary?.usageLimitContinue
  return {
    attached: true,
    fenced: (host.deps.store.getConversation(sessionId)?.currentFence ?? null) !== null,
    refusal: block ? block.refusal.message : null,
    behindPrompt: work ? work.actionablePrompts.length > 0 : summary?.status === 'attention',
    turnRunning,
    // Only a usage-limit pause holds other agents' mail; ordinary failed turns let agent mail run.
    ...(!turnRunning && ul ? { failedTurn: { usageLimit: ul } } : {})
  }
}

export function armStrandedDispatchMailCheck(
  runtime: HoldRuntime,
  db: OrchestrationDb,
  recipient: string,
  messageId?: string
): void {
  const readHold = async (cur: OrchestrationDb, signal: AbortSignal) => {
    const chat = async (id: string) => (signal.aborted ? null : readPublishedChatMailAdmitFacts(id))
    const r = await readDeliveryHoldAndTurnState(runtime, cur, recipient, chat, signal)
    return r.hold && r.holdWarning && !signal.aborted
      ? { description: r.holdWarning.message, scheduledUsageLimit: isScheduledUsageLimit(r.hold) }
      : null
  }
  armStrandedDispatchMail(runtime, db, recipient, readHold, messageId)
}

export const armStrandedGroupMessages = (
  runtime: HoldRuntime,
  db: OrchestrationDb,
  messages: readonly { id: string; to_handle: string; delivery_contract?: string | null }[]
): void =>
  messages.forEach((m) => {
    if (m.delivery_contract === 'current_delivery') {
      armStrandedDispatchMailCheck(runtime, db, m.to_handle, m.id)
    }
  })

export const armRestoredHeldDispatchMail = (runtime: HoldRuntime, db: OrchestrationDb): void =>
  listActiveDispatchesWithUnreadMail(db).forEach(({ dispatchId, messageId }) =>
    armStrandedDispatchMailCheck(runtime, db, `dispatch:${dispatchId}`, messageId)
  )
