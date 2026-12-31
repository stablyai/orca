import type { z } from 'zod'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { PeerMailDeliverParams } from '#shared/rpc-contract/orchestration/orchestration-peer-mail-params'
import type { BotRequestPerson } from '#shared/bots/access/bot-acts-for'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { resolveOrchestrationParty } from '../../../../orchestration/addressing/orchestration-party'
import { resolveBareOrchestrationRecipient } from '../messaging/recipient-routing'
import { prepareSessionRecipient } from '../messaging/session-recipient'
import { refuseLegacyAttachedRecipient } from '../messaging/legacy-attachment-recipient-refusal'
import { admitQueuedTerminalDelivery } from '../messaging/send-delivery-admission'
import { isPairedSenderUnverified } from '#shared/orchestration/mailbox/sender-verification'

const NOTHING_DELIVERED = { effectsApplied: false } as const

/** Stores peer mail for an agent that is no bot (or a reply to one) as this Orca's own mail, once.
 *  `landedAgain` reads whether a copy landed while the recipient was being prepared; `received`
 *  makes the answer for a stored copy from its mailbox and whether a waiter takes it. */
export async function storePeerMailForAgent<R>(
  runtime: OrcaRuntimeService,
  params: Pick<
    z.infer<typeof PeerMailDeliverParams>,
    | 'conversationId'
    | 'messageId'
    | 'senderLabel'
    | 'senderKnown'
    | 'sender'
    | 'subject'
    | 'type'
    | 'priority'
    | 'threadId'
    | 'replyTo'
  > & {
    to: string
    body: string | undefined
    peerFingerprint: string
    /** The server this Orca dials that opened the conversation, for mail it pulled. */
    environmentId?: string
    senderSnapshot: string | undefined
    /** The teammate whose share it came over. */
    teammateAsker?: BotRequestPerson
    /** Whether the resolved recipient may take it; otherwise it is dropped with a warning. */
    admits?: (to: string) => boolean
    /** A reply coming home to this Orca's own asker: see `resolveBareOrchestrationRecipient`. */
    noSenderToRefuse?: true
    /** Drops mail for a Run that no longer exists, so it can't hold its conversation. */
    dropIfRunMissing?: true
    /** Keeps refused mail at the address it names, so it can't hold its conversation. */
    keepIfRefused?: true
  },
  landedAgain: () => R | null | Promise<R | null>,
  received?: (to: string, takenByWaiter: boolean) => R | Promise<R>
): Promise<R | null> {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const { to } = params
  const terminalRecipient = await prepareSessionRecipient(runtime, to)
  // Read again after the wait: a copy of this delivery may have landed meanwhile.
  const landed = await landedAgain()
  if (landed) {
    return landed
  }
  const recipient = resolveBareOrchestrationRecipient({
    runtime,
    db,
    handle: to,
    terminalRecipient,
    ...(params.noSenderToRefuse ? { noSenderToRefuse: true } : {})
  })
  if (!recipient.ok) {
    if (
      params.dropIfRunMissing &&
      to.startsWith('run:') &&
      !db.runs.getRun(to.slice('run:'.length))
    ) {
      console.warn(
        `[orchestration] Dropped ${params.messageId} for ${to}: that Run no longer exists`
      )
      return null
    }
    if (!params.keepIfRefused) {
      throw new OrchestrationError(
        recipient.code,
        `${recipient.message} Nothing was delivered.`,
        NOTHING_DELIVERED
      )
    }
  }
  const mailbox = recipient.ok
    ? { to: recipient.to, runId: recipient.runId }
    : { to: resolveOrchestrationParty(to, db).address, runId: undefined }
  // A chat that led a Run may have taken part through that Run's mailbox.
  const tookPartByRun = () =>
    db.runs.getRunMailboxOwnerIdsForHandle(mailbox.to).some((id) => params.admits?.(`run:${id}`))
  if (
    params.admits &&
    !params.admits(mailbox.to) &&
    !params.admits(to) &&
    (recipient.ok || !tookPartByRun())
  ) {
    console.warn(
      `[orchestration] Dropped ${params.messageId} for ${to}: it took no part in that conversation`
    )
    return null
  }
  // Its mailbox is its Dispatch, which only its Run home writes to. A reply coming home keeps
  // main's check: the live pane only.
  const byRetainedHandle = !params.noSenderToRefuse
  refuseLegacyAttachedRecipient(runtime, db, mailbox.to, 'Nothing was delivered.', byRetainedHandle)
  // Relayed replies coming home must not stall peer-mail-relay backoff on an unreadable terminal;
  // direct peerMailDeliver calls still refuse permanently unreadable terminals before insert.
  const messageType = params.type ?? 'status'
  const takenByWaiter = params.noSenderToRefuse
    ? runtime.parts.mail.hasMessageWaiterFor(mailbox.to, messageType)
    : admitQueuedTerminalDelivery(runtime.parts.mail, db, mailbox.to, messageType, false)
  const stored = db.peerMail.insertPeerMailMessage({
    conversationId: params.conversationId,
    peerFingerprint: params.peerFingerprint,
    ...(params.environmentId ? { environmentId: params.environmentId } : {}),
    remoteParty: null,
    ...(params.teammateAsker ? { teammateAsker: params.teammateAsker } : {}),
    message: {
      id: params.messageId,
      from: params.senderLabel,
      senderUnverified: isPairedSenderUnverified(
        params.senderKnown,
        params.senderLabel,
        params.sender
      ),
      to: mailbox.to,
      subject: params.subject,
      body: params.body,
      type: params.type,
      priority: params.priority,
      threadId: params.threadId,
      replyTo: params.replyTo,
      runId: mailbox.runId,
      answerSenderSnapshot: params.senderSnapshot
    }
  })
  if (!stored.duplicate) {
    runtime.parts.mail.notifyMessageArrived(stored.message.to_handle, stored.message.type)
  }
  return received ? received(mailbox.to, takenByWaiter) : null
}
