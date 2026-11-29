/** Telling a bot request's sender how it ended: the outcome and its notice commit together, by the
 *  route the request came on, and only to a sender Orca can verify. */

import type { MessageRow } from '../../../../orchestration/db/orchestration-records'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { BotRequestOutcome } from '../../../../orchestration/db/bot-requests/bot-request-outcomes'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { botRequestUnansweredText } from '../../../../../bots/bot-request-view'
import {
  botRequestPendingText,
  type BotRequestPendingWhy
} from '../../../../../bots/bot-request-pending-view'
import { claimBotRequestPendingNotice } from '../../../../orchestration/db/bot-requests/bot-request-pending-notices'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { awaitsAnswer } from '../../../../../bots/bot-request-policy'
import { botRequestRecord } from './bot-request-record'
import { resolveReplyRecipient } from './recipient-routing'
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
  settled: () => void = () => {}
): boolean {
  const record = botRequestRecord(db, request.id)
  if (!record || !awaitsAnswer(record.purpose)) {
    settled()
    return true
  }
  const body = botRequestUnansweredText(record, why, reason)
  if (tellPeerSender(runtime, db, request, outcome, body, settled)) {
    return true
  }
  const sender = reachableSender(runtime, db, request)
  if (sender === 'unverified') {
    return false
  }
  // The outcome and its notice commit together, so a crash can't record one without the other.
  const told = runLifecycleWriteTransaction(db.db, 'bot_request_notice', () => {
    settled()
    if (!db.recordBotRequestOutcome(request.id, outcome) || sender === 'gone') {
      return null
    }
    return db.insertMessage({
      from: request.to_handle,
      to: sender.to,
      subject: replySubject(request.subject),
      body,
      threadId: request.thread_id ?? request.id,
      runId: sender.runId
    })
  })
  if (told) {
    // After any write this runs inside commits: the nudge routes mail in a transaction of its own.
    queueMicrotask(() => runtime.notifyMessageArrived(told.to_handle, told.type))
  }
  return true
}

/** A request from a paired computer is told over the conversation it came on, from the bot's own address. */
function tellPeerSender(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  request: MessageRow,
  outcome: BotRequestOutcome,
  body: string,
  settled: () => void
): boolean {
  const route = db.getPeerMailMessage(request.id)
  const conversation = route ? db.getPeerMailConversation(route.conversation_id) : undefined
  if (conversation?.role !== 'peer') {
    return false
  }
  const senderLabel = peerMailSenderLabel(runtime, request.to_handle)
  const sender = peerMailSender(runtime, request.to_handle)
  // The outcome and its queued notice commit together.
  const queued = runLifecycleWriteTransaction(db.db, 'bot_request_peer_notice', () => {
    settled()
    if (!db.recordBotRequestOutcome(request.id, outcome)) {
      return false
    }
    queuePeerMailReply(db, conversation.conversation_id, generateId('msg'), {
      senderLabel,
      fromAddress: request.to_handle,
      subject: replySubject(request.subject),
      body,
      threadId: request.thread_id ?? request.id,
      replyTo: request.id,
      sender,
      notice: { requestId: request.id }
    })
    return true
  })
  if (queued) {
    queueMicrotask(() => notifyPeerMailQueued(db.db))
  }
  return true
}

/** Tells a request's sender, once, that its request is still open but stuck: its chat couldn't
 *  start or hasn't taken it. Records no outcome, and names no request or thread on the mail, so
 *  nothing reads it as the request's end. Only an unanswered, ungrouped question or handoff gets it.
 *  'unverified' claims nothing, so a later pass tries again; 'gone' claims it and sends nothing. */
export function tellSenderPending(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  request: MessageRow,
  why: BotRequestPendingWhy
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
  const body = botRequestPendingText(record, request, why)
  const route = db.getPeerMailMessage(request.id)
  const conversation = route ? db.getPeerMailConversation(route.conversation_id) : undefined
  if (conversation?.role === 'peer') {
    const queued = runLifecycleWriteTransaction(db.db, 'bot_request_peer_pending_notice', () => {
      if (!claimBotRequestPendingNotice(db, request.id, why.kind)) {
        return false
      }
      queuePeerMailNotice(db, conversation.conversation_id, generateId('msg'), {
        senderLabel: peerMailSenderLabel(runtime, request.to_handle),
        fromAddress: request.to_handle,
        subject: replySubject(request.subject),
        body,
        sender: peerMailSender(runtime, request.to_handle)
      })
      return true
    })
    if (queued) {
      queueMicrotask(() => notifyPeerMailQueued(db.db))
    }
    return queued ? 'told' : 'skipped'
  }
  const sender = reachableSender(runtime, db, request)
  if (sender === 'unverified') {
    return 'unverified'
  }
  const told = runLifecycleWriteTransaction(db.db, 'bot_request_pending_notice', () => {
    if (!claimBotRequestPendingNotice(db, request.id, why.kind) || sender === 'gone') {
      return null
    }
    // No thread: a reader keyed on the request's thread must not take this for its answer.
    return db.insertMessage({
      from: request.to_handle,
      to: sender.to,
      subject: replySubject(request.subject),
      body,
      runId: sender.runId
    })
  })
  if (told) {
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
      return senderLineageUnproven(request.from_handle) ? 'unverified' : 'gone'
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
