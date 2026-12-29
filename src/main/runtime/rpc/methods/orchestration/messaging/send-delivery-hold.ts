import type { AddedReplyField } from '#shared/rpc-contract/added-reply-field'
import type { OrchestrationSendResult } from '#shared/orchestration/mailbox/orchestration-send-result'
import type { RuntimeKey } from '../../../../construction/runtime-key'
import type { RuntimeOrchestrationPart } from '../../../../orchestration/runtime-orchestration-part'
import type { AgentMailPart } from '../../../../orchestration/mailbox/agent-mail-part'
import type { AgentResumePart } from '../../../../agent-session/lifecycle/agent-resume-part'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { structuredMailboxCustody } from '../../../../orchestration/mailbox/routing/structured-session-mail-target'
import { getStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { structuredAgentSessionSendBlock } from '../../../../../native-chat/agent-session-wire/operations/structured-agent-session-send-preparation'
import { readStructuredMailAdmitFacts } from '../../../../orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host'
import {
  describeMailboxDeliveryHold,
  readMailboxDeliveryHold,
  type ChatMailAdmitFacts,
  type MailboxDeliveryHold
} from '../../../../orchestration/mailbox/delivery-hold/mailbox-delivery-hold'
import { heldMailDistro } from '../../../../orchestration/mailbox/delivery-hold/stopped-distro-mail-hold'
import {
  armStrandedDispatchMail,
  listActiveDispatchesWithUnreadMail
} from '../../../../orchestration/workers/reports/unread-worker-mail-bounce'
import type { SendRecipientWarning } from './recipient-routing'

/** Orca delivers this mail itself later, so it is not handed back to its sender meanwhile. */
const endsByItself = (hold: MailboxDeliveryHold | undefined) =>
  hold?.kind === 'host-paused' ||
  (hold?.kind === 'failed-turn' && hold.usageLimit?.state === 'scheduled')

type HoldRuntime = RuntimeKey & {
  parts: {
    orchestration: Pick<
      RuntimeOrchestrationPart,
      'getTerminalOrchestrationCliTarget' | 'getOrchestrationDb'
    >
    mail: Pick<
      AgentMailPart,
      'notifyMessageArrived' | 'readTerminalMailHold' | 'waitForMailHoldVerdict'
    >
    resume: Pick<AgentResumePart, 'readSleepingMailHold'>
  }
}

/** The receipt line for mail the delivery gate would hold right now; null when it would deliver.
 *  Never throws: the mail is already stored, so a failed read must not fail the send. */
export async function sendDeliveryHoldWarning(
  runtime: HoldRuntime,
  db: OrchestrationDb,
  recipient: string
): Promise<SendRecipientWarning | null> {
  try {
    return (await readDeliveryHoldWithWarning(runtime, db, recipient))?.warning ?? null
  } catch (error) {
    console.warn('[orchestration] delivery hold read failed', recipient, error)
    return null
  }
}

async function readDeliveryHoldWithWarning(
  runtime: HoldRuntime,
  db: OrchestrationDb,
  recipient: string,
  readChatAdmit = readStructuredMailAdmitFacts,
  signal?: AbortSignal
): Promise<{ hold: MailboxDeliveryHold; warning: SendRecipientWarning } | null> {
  if (signal?.aborted) {
    return null
  }
  if (recipient.startsWith('dispatch:')) {
    const dispatch = db.dispatches.getDispatchContextById(recipient.slice('dispatch:'.length))
    // Mail to a Dispatch not running now follows its Task, not a terminal's note.
    if (dispatch?.status !== 'dispatched') {
      return null
    }
  }
  const sleeping = await runtime.parts.resume.readSleepingMailHold(recipient)
  if (signal?.aborted) {
    return null
  }
  const hold =
    sleeping ??
    (await readMailboxDeliveryHold(recipient, {
      chatSessionFor: (mailbox) => {
        const custody = structuredMailboxCustody(mailbox, db)
        return typeof custody === 'object' ? custody.sessionId : null
      },
      readChatAdmit,
      readTerminalHold: async (mailbox) => {
        await runtime.parts.mail.waitForMailHoldVerdict(mailbox)
        return runtime.parts.mail.readTerminalMailHold(mailbox)
      }
    }))
  const warning: SendRecipientWarning | null = hold
    ? {
        code: 'recipient_delivery_held',
        recipient,
        message: describeMailboxDeliveryHold(
          recipient,
          hold,
          // The receiver runs the command, so name the CLI its own terminal resolves.
          hold.kind === 'unverified'
            ? runtime.parts.orchestration.getTerminalOrchestrationCliTarget(hold.terminal)
                .cliCommand
            : undefined
        )
      }
    : null
  return hold && warning ? { hold, warning } : null
}

/** A stored send's receipt with the hold line added, when the delivery gate would hold it. A message
 *  a waiting `check --wait` took is read by that call, so no hold applies to it. */
export async function withDeliveryHoldWarning<T>(
  sent: T,
  runtime: HoldRuntime,
  db: OrchestrationDb,
  recipient: string,
  takenByWaiter: boolean
): Promise<T | (T & { warnings: SendRecipientWarning[] })> {
  const result =
    takenByWaiter || isLifecycleRejection(sent) || isRecordedStatusNote(sent)
      ? null
      : await readDeliveryHoldWithWarning(runtime, db, recipient).catch((error) => {
          console.warn('[orchestration] delivery hold read failed', recipient, error)
          return null
        })
  if (!result || typeof sent !== 'object' || sent === null) {
    return sent
  }
  if (!endsByItself(result.hold)) {
    const msg =
      'message' in sent && sent.message && typeof sent.message === 'object' ? sent.message : null
    const id = msg && 'id' in msg && typeof msg.id === 'string' ? msg.id : undefined
    armStrandedDispatchMailCheck(runtime, recipient, id)
  }
  const prior = 'warnings' in sent && Array.isArray(sent.warnings) ? sent.warnings : []
  return { ...sent, warnings: [...prior, result.warning] } satisfies AddedReplyField<
    OrchestrationSendResult,
    'warnings'
  >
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
  const distroHold = heldMailDistro(sessionId)
  return {
    attached: true,
    fenced: (host.deps.store.getConversation(sessionId)?.currentFence ?? null) !== null,
    refusal: block ? block.refusal.message : null,
    behindPrompt: work ? work.actionablePrompts.length > 0 : summary?.status === 'attention',
    turnRunning,
    ...(distroHold ? { distroHold } : {}),
    // Only a usage-limit pause holds other agents' mail; ordinary failed turns let agent mail run.
    ...(!turnRunning && ul ? { failedTurn: { usageLimit: ul } } : {})
  }
}

export function armStrandedDispatchMailCheck(
  runtime: HoldRuntime,
  recipient: string,
  messageId?: string
): void {
  const readHold = async (cur: OrchestrationDb, signal: AbortSignal) => {
    const chat = async (id: string) => (signal.aborted ? null : readPublishedChatMailAdmitFacts(id))
    const r = await readDeliveryHoldWithWarning(runtime, cur, recipient, chat, signal)
    return r && !signal.aborted
      ? { description: r.warning.message, scheduledUsageLimit: endsByItself(r.hold) }
      : null
  }
  armStrandedDispatchMail(runtime, recipient, readHold, messageId)
}

export const armStrandedGroupMessages = (
  runtime: HoldRuntime,
  messages: readonly { id: string; to_handle: string; delivery_contract?: string | null }[]
): void =>
  messages.forEach((m) => {
    if (m.delivery_contract === 'current_delivery') {
      armStrandedDispatchMailCheck(runtime, m.to_handle, m.id)
    }
  })

export const armRestoredHeldDispatchMail = (runtime: HoldRuntime, db: OrchestrationDb): void =>
  listActiveDispatchesWithUnreadMail(db).forEach(({ dispatchId, messageId }) =>
    armStrandedDispatchMailCheck(runtime, `dispatch:${dispatchId}`, messageId)
  )
