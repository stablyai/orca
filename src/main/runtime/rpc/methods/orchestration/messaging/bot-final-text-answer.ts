/** A group room's question to a bot here that ended with no reply: its final text is the answer. */

import type { MessageRow } from '../../../../orchestration/db/orchestration-records'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { isQuietBotResult } from '#shared/bot-quiet-result'
import { readAgentJournalTurnOutcome } from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import { structuredAgentSessionTurnReply } from '#shared/agent-session/requests/structured-agent-session-turn-reply'
import { requireStructuredHostUnlessShuttingDown } from '../../../../../bots/hosts/bot-structured-host'
import { mailIdsOf } from '../../../../../bots/turns/bot-turn-window'
import { generateId } from '../../../../orchestration/db/generated-id'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { notifyPeerMailQueued } from '../../../../orchestration/federation/peer-mail/peer-mail-waiters'
import { botRequestRecord } from './bot-request-record'
import { queueReplyToPeer } from './peer-mail-reply'

/** The final text of the turn that took this question; null unless that turn succeeded, answered
 *  nothing else (its words could then be meant for someone outside the room) and left the work to
 *  no worker or other bot (its words could then be only a promise). */
export async function readFinalTextAnswer(
  runtime: OrcaRuntimeService,
  sessionId: string,
  question: MessageRow
): Promise<string | null> {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const operationId = question.whole_offer_operation_id
  if (
    !operationId ||
    !botRequestRecord(db, question.id)?.takesFinalText ||
    db.botRequests.workedOnElsewhere(question.id)
  ) {
    return null
  }
  const reads = await (
    await requireStructuredHostUnlessShuttingDown(runtime)
  ).journalReads(sessionId)
  const { snapshot } = await reads.operationWindow({
    operationIds: [operationId],
    throughAnchoredTurns: true,
    withoutToolOutput: true
  })
  for (const { itemId, body } of snapshot.items) {
    if (body.kind !== 'turn' || readAgentJournalTurnOutcome(body) !== 'success') {
      continue
    }
    const { turnItemId, messages } = await reads.turnAttribution(
      body.turnId,
      snapshot.cursor.sequence
    )
    const onlyThis = messages?.every((message) => {
      const mailIds = mailIdsOf(message.body)
      return mailIds.length > 0 && mailIds.every((id) => id === question.id)
    })
    if (turnItemId === itemId && messages?.length && onlyThis) {
      const text = structuredAgentSessionTurnReply(snapshot.items, itemId).botProse.trim()
      return text && !isQuietBotResult(text) ? text : null
    }
  }
  return null
}

/** Queues it over the question's paired conversation; runs in the write that decides the question.
 *  False when it can't go there, so the notice is sent instead. */
export function sendFinalTextAnswer(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  question: MessageRow,
  body: string
): boolean {
  const route = db.peerMail.getPeerMailMessage(question.id)
  const conversation = route && db.peerMail.getPeerMailConversation(route.conversation_id)
  if (conversation?.role !== 'peer' || db.botRequests.workedOnElsewhere(question.id)) {
    return false
  }
  try {
    queueReplyToPeer(runtime, db, question, {
      conversationId: conversation.conversation_id,
      id: generateId('msg'),
      from: question.to_handle,
      body
    })
  } catch (error) {
    if (error instanceof OrchestrationError && error.code === 'relay_quota_exceeded') {
      return false
    }
    throw error
  }
  queueMicrotask(() => notifyPeerMailQueued(db.db))
  return true
}
