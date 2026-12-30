/** When an answered handoff's work ended, so the sender's dock stops counting the bot's later,
 *  unrelated workers for it. */

import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { AgentSessionJournalReads } from '../../../../../native-chat/agent-session-journal/journal-reads'
import { hasPendingFollowUpMail } from '../../../../orchestration/mailbox/questions/question-reconcile'
import { chatHandles, sessionMailboxes } from './bot-status-waiting-ask'
import { canonicalOrcaSessionId } from '../../../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import { answeredOnCard } from '../../../../../bots/requests/bot-request-view'
import { botRequestRecord } from './bot-request-record'
import { isBotAnswerTo } from './bot-request-answer'
import {
  isOrcaSessionId,
  parseOrcaSessionAddress
} from '#shared/agent-session/identity/orca-session-address'

// The partial idx_dispatch_active_creator_orca_session holds only running dispatches, keyed by
// creator: the check seeks this chat's own, reading neither its finished ones nor other chats'.
export const ACTIVE_DISPATCH_SQL = `SELECT 1 FROM dispatch_contexts INDEXED BY idx_dispatch_active_creator_orca_session
  WHERE creator_orca_session_id IN (?, ?) AND status IN ('pending', 'dispatched') LIMIT 1`

const ACTIVE_RUN_DISPATCH_SQL = `SELECT 1 FROM runs r CROSS JOIN dispatch_contexts d ON d.run_id = r.id
  WHERE r.coordinator_orca_session_id IN (?, ?) AND d.status IN ('pending', 'dispatched') LIMIT 1`

/** Something the chat started still runs: its workers' reports wake it again on its requests.
 *  A turn after /clear runs as the successor session, but its workers' creator is the /clear root.
 *  `inheritsRuns`: on requests from a replaced Home Chat, whose workers came with its Runs. */
export function botChatWorking(
  db: OrchestrationDb,
  sessionId: string,
  inheritsRuns = false
): boolean {
  const root = isOrcaSessionId(sessionId) ? canonicalOrcaSessionId(sessionId) : sessionId
  return (
    inheritsRuns ? [ACTIVE_DISPATCH_SQL, ACTIVE_RUN_DISPATCH_SQL] : [ACTIVE_DISPATCH_SQL]
  ).some((sql) => db.db.prepare(sql).get(sessionId, root) !== undefined)
}

/** An answered handoff's work ended: a successful turn on it is still the chat's newest, nothing the
 *  chat started runs, and no mail is on its way to wake it again. Returns replies to show in a quiet Home. */
export async function closeEndedHandoffs(
  db: OrchestrationDb,
  botId: string,
  {
    sessionId,
    turnId,
    reads,
    requestIds,
    turnMailIds,
    inheritsRuns,
    quietHome
  }: {
    sessionId: string
    turnId: string
    reads: Pick<AgentSessionJournalReads, 'input'>
    requestIds: readonly string[]
    /** Mail the ended turn itself took: its send rows may not be retired yet. */
    turnMailIds: ReadonlySet<string>
    inheritsRuns: boolean
    quietHome: boolean
  }
): Promise<string[]> {
  // Only handoffs answered and not yet closed: a later turn on the same acting turn stops here.
  const closing = requestIds.filter((id) => {
    if (db.botRequests.getBotRequest(id)?.purpose !== 'handoff') {
      return false
    }
    const end = db.botRequestOutcomes.getBotRequestOutcomeEnd(id)
    return end?.endedAt === null && (end.outcome === 'answered' || end.outcome === 'posted')
  })
  if (closing.length === 0) {
    return []
  }
  // Between turns, and this turn is still the newest. The last await: nothing interleaves below.
  const { results } = await reads.input({
    kind: 'batch',
    reads: [{ kind: 'newest-turn' }, { kind: 'pending-submissions' }]
  })
  const [newest, pending] = results
  if (
    newest?.kind !== 'newest-turn' ||
    pending?.kind !== 'pending-submissions' ||
    newest.turn?.turnId !== turnId ||
    newest.turn.state === 'running' ||
    pending.submissions.length > 0
  ) {
    return []
  }
  if (botChatWorking(db, sessionId, inheritsRuns)) {
    return []
  }
  const own = new Set([...turnMailIds, ...requestIds])
  // A card reserved for this chat that this turn didn't take opens a later turn on the handoff.
  const held = db.db
    .prepare('SELECT message_id FROM structured_mail_sends WHERE session_id = ?')
    .all(sessionId)
  if (held.some(({ message_id }) => typeof message_id === 'string' && !own.has(message_id))) {
    return []
  }
  const handles = chatHandles(sessionId)
  if (hasPendingFollowUpMail(db, sessionMailboxes(db, handles), [...own])) {
    return []
  }
  const replies: string[] = []
  for (const id of closing) {
    if (
      db.botRequestOutcomes.hasOpenChildBotRequest({
        fromBotId: botId,
        fromHandles: handles,
        parentId: id
      })
    ) {
      continue
    }
    const firstEnd = db.botRequestOutcomes.recordBotHandoffEnded(id)
    if (firstEnd && quietHome) {
      const text = siblingHandoffReply(db, botId, handles, id)
      if (text) {
        replies.push(text)
      }
    }
  }
  return replies
}

/** Only the direct reply this Home sent back to another of its owner's chats. */
function siblingHandoffReply(
  db: OrchestrationDb,
  botId: string,
  handles: readonly string[],
  id: string
): string | null {
  const record = botRequestRecord(db, id)
  if (
    record?.fromBotId !== botId ||
    record.toBotId !== botId ||
    !answeredOnCard(record) ||
    record.group ||
    record.conversation !== null ||
    record.askers?.length !== 1 ||
    record.askers[0]?.kind !== 'owner'
  ) {
    return null
  }
  const request = db.inbox.getMessageById(id)
  if (
    !request ||
    !handles.includes(request.to_handle) ||
    !parseOrcaSessionAddress(request.from_handle) ||
    handles.includes(request.from_handle)
  ) {
    return null
  }
  const answer = db.inbox
    .getThreadMessagesFor(request.thread_id ?? id, request.from_handle)
    .findLast((reply) => isBotAnswerTo(reply.payload, id))
  return answer?.reply_to === id && answer.from_handle === request.to_handle ? answer.body : null
}
