// The mail that came back for one ask to a paired computer's agent. An ask sent into a thread is
// answered in that thread, so several asks can share one, and each reply goes to the ask it names.
// A decline or unpair notice comes back in the thread named after the ask instead, so both are read.
import type { OrchestrationDb } from '../../db/orchestration-db'
import { isClientEnvironment } from './client-ask-environment'

export type ClientAskReply = { id: string; body: string; payload: string | null }

type SentClientAsk = {
  threadId: string | null
  /** Only a question awaits word; `open` until it is settled. */
  question: { open: boolean } | null
}

const text = (value: unknown): string | null => (typeof value === 'string' ? value : null)

/** A question or handoff this Orca sent, the two that have cards. */
function sentClientAsk(db: OrchestrationDb, messageId: string): SentClientAsk | null {
  const question = db.db
    .prepare('SELECT thread_id, awaiting FROM peer_questions_out WHERE message_id = ?')
    .get(messageId)
  if (question) {
    return { threadId: text(question.thread_id), question: { open: question.awaiting === 1 } }
  }
  // CROSS JOIN keeps the order: each conversation's index probe, never a scan of every relayed item.
  const handoff = db.db
    .prepare(
      `SELECT json_extract(i.payload, '$.threadId') AS thread_id
       FROM peer_mail_conversations c
       CROSS JOIN federation_relay_items i ON i.dispatch_id = c.conversation_id
         AND i.direction = 'to_worker' AND i.message_id = ?
       WHERE c.role = 'home' AND i.kind = 'client_ask'
         AND json_extract(i.payload, '$.type') = 'handoff'`
    )
    .get(messageId)
  return handoff ? { threadId: text(handoff.thread_id), question: null } : null
}

/** The request a reply names: older computers name it only on an answer or notice, or not at all. */
function requestNamed(replyTo: unknown, payload: string | null): string | null {
  if (typeof replyTo === 'string') {
    return replyTo
  }
  try {
    const marks: unknown = payload ? JSON.parse(payload) : null
    if (typeof marks !== 'object' || marks === null) {
      return null
    }
    return (
      ('requestId' in marks ? text(marks.requestId) : null) ??
      ('botRequestNotice' in marks ? text(marks.botRequestNotice) : null)
    )
  } catch {
    return null
  }
}

export function clientAskReplies(
  db: OrchestrationDb,
  messageId: string
): { question: { open: boolean } | null; replies: ClientAskReply[] } {
  // A reset forgets handoffs but keeps their replies, so one without a record still reads its thread.
  const ask = sentClientAsk(db, messageId)
  const question = ask?.question ?? null
  const replies = db.db
    .prepare(
      `SELECT m.id, m.body, m.payload, m.reply_to, m.thread_id, c.environment_id
       FROM messages m
       LEFT JOIN peer_mail_messages p ON p.message_id = m.id
       LEFT JOIN peer_mail_conversations c
         ON c.conversation_id = p.conversation_id AND c.role = 'home'
       WHERE m.thread_id IN (?, ?) ORDER BY m.rowid`
    )
    .all(messageId, ask?.threadId ?? messageId)
    .filter((row) => {
      // Orca's own notice that a question's pairing ended came over no conversation.
      if (!question && !isClientEnvironment(text(row.environment_id))) {
        return false
      }
      const named = requestNamed(row.reply_to, text(row.payload))
      if (named === messageId) {
        return true
      }
      return row.thread_id === messageId && (named === null || sentClientAsk(db, named) === null)
    })
  return {
    question,
    replies: replies.map((row) => ({
      id: String(row.id),
      body: String(row.body),
      payload: text(row.payload)
    }))
  }
}
