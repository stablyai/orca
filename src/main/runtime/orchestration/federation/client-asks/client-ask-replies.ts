// The mail that came back for one ask to a paired computer's agent. An ask sent into a thread is
// answered in that thread, so several asks can share one, and each reply goes to the ask it names,
// or, when it names this Orca's own reply, to the ask that reply was about.
// A decline or unpair notice comes back in the thread named after the ask instead, so both are read.
import type { OrchestrationDb } from '../../db/orchestration-db'
import { HANDOFF } from '../peer-mail/peer-questions-out'
import { CLIENT_ENVIRONMENT_PREFIX, isClientEnvironment } from './client-ask-environment'

type ClientAskReply = { id: string; body: string; payload: string | null }

type SentClientAsk = {
  threadId: string | null
  /** Only a question awaits word; `open` until it is settled. */
  question: { open: boolean } | null
  /** Sent to a paired server, which took it at once (`send --on`). */
  delivered: boolean
}

const text = (value: unknown): string | null => (typeof value === 'string' ? value : null)

type SentClientItem = SentClientAsk | { repliedTo: string | null }

/** A question or handoff this Orca sent, the two that have cards, or its reply to returned mail. */
function sentClientItem(db: OrchestrationDb, messageId: string): SentClientItem | null {
  const question = db.db
    .prepare(
      'SELECT thread_id, awaiting, environment_id FROM peer_questions_out WHERE message_id = ?'
    )
    .get(messageId)
  if (question) {
    return {
      threadId: text(question.thread_id),
      question: question.awaiting === HANDOFF ? null : { open: question.awaiting === 1 },
      delivered: !isClientEnvironment(text(question.environment_id))
    }
  }
  // CROSS JOIN keeps the order: each conversation's index probe, never a scan of every relayed item.
  const item = db.db
    .prepare(
      `SELECT i.kind, json_extract(i.payload, '$.threadId') AS thread_id,
         json_extract(i.payload, '$.replyTo') AS reply_to
       FROM peer_mail_conversations c
       CROSS JOIN federation_relay_items i ON i.dispatch_id = c.conversation_id
         AND i.direction = 'to_worker' AND i.message_id = ?
       WHERE c.role = 'home' AND c.environment_id LIKE '${CLIENT_ENVIRONMENT_PREFIX}%'
         AND (i.kind = 'client_reply'
           OR (i.kind = 'client_ask' AND json_extract(i.payload, '$.type') = 'handoff'))`
    )
    .get(messageId)
  if (!item) {
    return null
  }
  return item.kind === 'client_reply'
    ? { repliedTo: text(item.reply_to) }
    : { threadId: text(item.thread_id), question: null, delivered: false }
}

/** The ask a named message is or continues, back through this Orca's replies and the mail each
 *  answered; null when that ends at no known ask. */
function askContinued(db: OrchestrationDb, named: string, known: Map<string, string | null>) {
  const passed: string[] = []
  let ask: string | null = null
  for (let id: string | null = named; id !== null && !passed.includes(id);) {
    const found = known.get(id)
    if (found !== undefined) {
      ask = found
      break
    }
    passed.push(id)
    const sent = sentClientItem(db, id)
    if (sent && !('repliedTo' in sent)) {
      ask = id
      break
    }
    const answered = sent?.repliedTo
      ? db.db.prepare('SELECT reply_to, payload FROM messages WHERE id = ?').get(sent.repliedTo)
      : undefined
    id = answered ? requestNamed(answered.reply_to, text(answered.payload)) : null
  }
  passed.forEach((id) => known.set(id, ask))
  return ask
}

/** The request a reply names: older computers name it only on an answer or notice, or not at all. */
export function requestNamed(replyTo: unknown, payload: string | null): string | null {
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
): Pick<SentClientAsk, 'question' | 'delivered'> & { replies: ClientAskReply[] } {
  // A reset forgets handoffs but keeps their replies, so one without a record still reads its thread.
  const sent = sentClientItem(db, messageId)
  const ask = sent && !('repliedTo' in sent) ? sent : null
  const question = ask?.question ?? null
  const known = new Map<string, string | null>([[messageId, messageId]])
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
      if (!question && row.environment_id === null) {
        return false
      }
      const named = requestNamed(row.reply_to, text(row.payload))
      const about = named === null ? null : askContinued(db, named, known)
      if (about === messageId) {
        // A question's card shows its answer; what was said after it keeps its own row in the chat.
        return named === messageId || !question
      }
      // One that names mail of no known ask keeps its own row too: no card would show it.
      return named === null && row.thread_id === messageId
    })
  return {
    question,
    delivered: ask?.delivered ?? false,
    replies: replies.map((row) => ({
      id: String(row.id),
      body: String(row.body),
      payload: text(row.payload)
    }))
  }
}
