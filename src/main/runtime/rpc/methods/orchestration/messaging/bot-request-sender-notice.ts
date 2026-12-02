/** Telling a bot request's sender how it ended: the outcome and its notice commit together, by the
 *  route the request came on, and only to a sender Orca can verify. */

import type { MessageRow } from '../../../../orchestration/db/orchestration-records'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { BotRequestOutcome } from '../../../../orchestration/db/bot-requests/bot-request-outcomes'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { answeredOnCard, botRequestUnansweredText } from '../../../../../bots/bot-request-view'
import {
  botRequestNotStartedText,
  type BotRequestNotStarted
} from '../../../../../bots/bot-request-pending-view'
import { claimBotRequestPendingNotice } from '../../../../orchestration/db/bot-requests/bot-request-pending-notices'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { awaitsAnswer } from '../../../../../bots/bot-request-policy'
import { botRequestRecord } from './bot-request-record'
import { resolveBareOrchestrationRecipient, resolveReplyRecipient } from './recipient-routing'
import { mayNameSession } from './session-recipient'
import {
  peerMailSender,
  peerMailSenderLabel,
  queuePeerMailNotice,
  queuePeerMailReply
} from '../../../../orchestration/federation/peer-mail/peer-mail-delivery'
import { notifyPeerMailQueued } from '../../../../orchestration/federation/peer-mail/peer-mail-waiters'
import { generateId } from '../../../../orchestration/db/generated-id'
import {
  readAgentSessionRecordStore,
  resolveLineageRunningSession
} from '../../../../orchestration/addressing/session-lineage/structured-session-lineage'
import { ORCA_SESSION_ADDRESS_PREFIX } from '../../../../../../shared/agent-session/identity/orca-session-address-prefix'
import {
  isOrcaSessionId,
  parseOrcaSessionAddress
} from '../../../../../../shared/agent-session/identity/orca-session-address'
import { lookupOrcaAgentSession } from '../../../../orchestration/mailbox/routing/structured-session-mail-address'
import { runLifecycleWriteTransaction } from '../../../../orchestration/db/lifecycle-write-transaction-runner'
import { replySubject } from '../../../../../../shared/orchestration/mailbox/reply-subject'
import { isLegacyAttachmentRefusal } from './legacy-attachment-recipient-refusal'
import {
  isBotRequestDelegatedChild,
  parentBotRequestOf,
  recordBotRequestDelegationWake
} from '../../../../orchestration/db/bot-requests/bot-request-delegations'

// Session senders resolve against the session records, which a restart leaves uninstalled until asked.
export async function ensureSenderRecords(
  runtime: OrcaRuntimeService,
  requests: readonly (MessageRow | null | undefined)[]
): Promise<void> {
  if (requests.some((request) => request && mayNameSession(request.from_handle))) {
    await runtime.ensureStructuredAgentSessionHost().catch(() => undefined)
  }
}

/** False leaves the request as it was: its sender cannot be verified yet, so a later end retries.
 *  `settled` runs in the same write as the outcome whenever the request is settled here. */
export function tellSender(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  request: MessageRow,
  outcome: BotRequestOutcome,
  why: Parameters<typeof botRequestUnansweredText>[1],
  reason?: string,
  settled: () => void = () => {},
  /** The delegated bot whose turn failed, when this request is told on its behalf. */
  failedBot?: string
): boolean {
  const stored = botRequestRecord(db, request.id)
  const record = stored && failedBot ? { ...stored, toBotName: failedBot } : stored
  if (!record || !awaitsAnswer(record.purpose)) {
    settled()
    return true
  }
  if (why === 'failed-continues') {
    tellContinuingParent(runtime, db, request.id, reason, failedBot ?? record.toBotName)
  }
  const upstreamWaiting = why === 'ended' && isBotRequestDelegatedChild(db, request.id)
  return (
    deliverNotice(runtime, db, request, {
      body: botRequestUnansweredText(record, why, reason, upstreamWaiting),
      settled,
      // The outcome and its notice commit together, so a crash can't record one without the other.
      claim: () => db.recordBotRequestOutcome(request.id, outcome),
      ends: true,
      // A local handoff the recipient read and ended its turn on is still its job; record the outcome
      // passively on the sender's card/room instead of waking the sender with mail.
      passiveLocally:
        why === 'ended' &&
        record.purpose === 'handoff' &&
        (Boolean(record.group) || answeredOnCard(record)) &&
        !upstreamWaiting
    }) !== 'unverified'
  )
}

/** A child that resumes on its own is not done: its parent's asker hears so now, instead of being
 *  told to redo the work once the delegating bot goes idle. */
function tellContinuingParent(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  childId: string,
  reason: string | undefined,
  failedBot: string
): void {
  const parentId = isBotRequestDelegatedChild(db, childId) ? parentBotRequestOf(db, childId) : null
  const parent =
    parentId && db.getBotRequestOutcome(parentId) === null ? db.getMessageById(parentId) : undefined
  if (parent) {
    tellSender(runtime, db, parent, 'unanswered', 'failed-continues', reason, undefined, failedBot)
  }
}

/** Tells a request's sender, once, that its request is still open but its chat's agent never
 *  started for it. Records no outcome, and names no request or thread on the mail, so nothing reads
 *  it as the request's end. Only an unanswered, ungrouped question or handoff gets it.
 *  'unverified' claims nothing, so a later failure may still tell it; 'gone' claims it and sends nothing. */
export function tellSenderNotStarted(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  request: MessageRow,
  attempt: Parameters<typeof claimBotRequestPendingNotice>[2],
  why: BotRequestNotStarted
): 'told' | 'skipped' | 'unverified' {
  const record = botRequestRecord(db, request.id)
  if (
    !record ||
    record.group ||
    (record.purpose !== 'question' && record.purpose !== 'handoff') ||
    db.getBotRequestOutcome(request.id) !== null
  ) {
    return 'skipped'
  }
  return deliverNotice(runtime, db, request, {
    body: botRequestNotStartedText(record, request, why),
    settled: () => {},
    claim: () => claimBotRequestPendingNotice(db, request.id, attempt),
    ends: false
  })
}

type Notice = {
  body: string
  settled: () => void
  /** Claims the notice inside its write; false when it was already given. */
  claim: () => boolean
  /** The request's end, which names it and its thread; otherwise a word that names neither. */
  ends: boolean
  /** Claims without mailing a local sender; a paired sender is still told. */
  passiveLocally?: boolean
}

/** Sends a notice by the route the request came on: over its paired conversation, from the bot's
 *  own address, or to its local sender once Orca can verify it. The claim and the mail commit
 *  together. */
function deliverNotice(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  request: MessageRow,
  notice: Notice
): 'told' | 'skipped' | 'unverified' {
  const subject = replySubject(request.subject)
  const threadId = request.thread_id ?? request.id
  const route = db.getPeerMailMessage(request.id)
  const conversation = route ? db.getPeerMailConversation(route.conversation_id) : undefined
  if (conversation?.role === 'peer') {
    const reply = {
      senderLabel: peerMailSenderLabel(runtime, request.to_handle),
      fromAddress: request.to_handle,
      subject,
      body: notice.body,
      sender: peerMailSender(runtime, request.to_handle)
    }
    const queued = runLifecycleWriteTransaction(db.db, 'bot_request_peer_notice', () => {
      notice.settled()
      if (!notice.claim()) {
        return false
      }
      const id = generateId('msg')
      if (notice.ends) {
        queuePeerMailReply(db, conversation.conversation_id, id, {
          ...reply,
          threadId,
          replyTo: request.id,
          notice: { requestId: request.id }
        })
      } else {
        queuePeerMailNotice(db, conversation.conversation_id, id, reply)
      }
      return true
    })
    if (queued) {
      queueMicrotask(() => notifyPeerMailQueued(db.db))
    }
    return queued ? 'told' : 'skipped'
  }
  const sender = notice.passiveLocally ? 'gone' : reachableSender(runtime, db, request)
  if (sender === 'unverified') {
    return 'unverified'
  }
  const told = runLifecycleWriteTransaction(db.db, 'bot_request_notice', () => {
    notice.settled()
    if (!notice.claim() || sender === 'gone') {
      return null
    }
    const message = db.insertMessage({
      from: request.to_handle,
      to: sender.to,
      subject,
      body: notice.body,
      // A word that is not the request's end names no thread, so nothing keyed on it reads it.
      ...(notice.ends ? { threadId, replyTo: request.id } : {}),
      runId: sender.runId
    })
    if (notice.ends) {
      recordBotRequestDelegationWake(db, request.id, message.id)
    }
    return message
  })
  if (told) {
    // After any write this runs inside commits: the nudge routes mail in a transaction of its own.
    queueMicrotask(() => runtime.notifyMessageArrived(told.to_handle, told.type))
  }
  return told ? 'told' : 'skipped'
}

// 'gone': the sender is proven closed, unknown or on another host, so nothing would read a notice.
// 'unverified': the session records are not installed, or its /clear lineage can't be read yet,
// which proves neither.
function reachableSender(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  request: MessageRow
): ReturnType<typeof resolveReplyRecipient> | 'gone' | 'unverified' {
  if (mayNameSession(request.from_handle) && !readAgentSessionRecordStore()) {
    return 'unverified'
  }
  try {
    return resolveReplyRecipient({
      runtime,
      db,
      originalFrom: request.from_handle,
      originalRunId: request.run_id,
      // A bot request comes from a chat or a worker, never a terminal agent.
      terminalRecipient: null
    })
  } catch (error) {
    if (error instanceof OrchestrationError) {
      const from = request.from_handle
      // The notice keeps main's routing for a sender working another Orca's Task: it reads it after.
      // Only a bare sender's resolution gives these codes for an attachment.
      const bare = !from.startsWith('run:') && !from.startsWith('dispatch:')
      if (bare && isLegacyAttachmentRefusal(error)) {
        const kept = resolveBareOrchestrationRecipient({
          runtime,
          db,
          handle: from,
          senderRunId: request.run_id,
          terminalRecipient: null,
          keepLegacyAttachedRouting: true
        })
        if (kept.ok) {
          return { to: kept.to, runId: kept.runId ?? request.run_id }
        }
      }
      return senderLineageUnproven(from) ? 'unverified' : 'gone'
    }
    throw error
  }
}

/** A known session whose /clear successor has no readable record yet: not proof that it ended. */
function senderLineageUnproven(from: string): boolean {
  const sessionId = from.startsWith(ORCA_SESSION_ADDRESS_PREFIX)
    ? parseOrcaSessionAddress(from)
    : isOrcaSessionId(from)
      ? from
      : null
  const store = sessionId ? readAgentSessionRecordStore() : null
  if (!sessionId || !store) {
    return false
  }
  try {
    const found = lookupOrcaAgentSession(store, sessionId)
    const known =
      found.kind === 'found'
        ? found.record.sessionId
        : found.kind === 'provider-id'
          ? found.orcaSessionId
          : null
    return known !== null && resolveLineageRunningSession(store, known).kind === 'unverifiable'
  } catch {
    return true
  }
}
