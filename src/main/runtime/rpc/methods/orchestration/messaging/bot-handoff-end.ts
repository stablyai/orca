/** When an answered handoff's work ended, so the sender's dock stops counting the bot's later,
 *  unrelated workers for it. */

import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { AgentSessionJournalReads } from '../../../../../native-chat/agent-session-journal/journal-reads'
import { hasPendingFollowUpMail } from '../../../../orchestration/mailbox/questions/question-reconcile'
import { chatHandles, sessionMailboxes } from './bot-status-waiting-ask'
import { canonicalOrcaSessionId } from '../../../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import { isOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'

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

/** Nothing of this chat runs, waits in its queue or is about to wake it. `turnId`: and that turn is
 *  still its newest. Reads the journal once, then decides without another await. */
export async function botChatRests(
  db: OrchestrationDb,
  {
    sessionId,
    turnId,
    reads,
    ownMailIds,
    inheritsRuns
  }: {
    sessionId: string
    turnId?: string
    reads: Pick<AgentSessionJournalReads, 'input'>
    /** Mail already with the chat: its send rows may not be retired yet. */
    ownMailIds: ReadonlySet<string>
    inheritsRuns: boolean
  }
): Promise<boolean> {
  const { results } = await reads.input({
    kind: 'batch',
    reads: [{ kind: 'newest-turn' }, { kind: 'pending-submissions' }]
  })
  const [newest, pending] = results
  if (
    newest?.kind !== 'newest-turn' ||
    pending?.kind !== 'pending-submissions' ||
    (turnId !== undefined && newest.turn?.turnId !== turnId) ||
    newest.turn?.state === 'running' ||
    // Its own failure path tells the senders why.
    newest.turn?.outcome === 'failure' ||
    pending.submissions.length > 0
  ) {
    return false
  }
  if (botChatWorking(db, sessionId, inheritsRuns)) {
    return false
  }
  // A card reserved for this chat that it hasn't taken opens a later turn.
  const held = db.db
    .prepare('SELECT message_id FROM structured_mail_sends WHERE session_id = ?')
    .all(sessionId)
  if (
    held.some(({ message_id }) => typeof message_id === 'string' && !ownMailIds.has(message_id))
  ) {
    return false
  }
  return !hasPendingFollowUpMail(db, sessionMailboxes(db, chatHandles(sessionId)), [...ownMailIds])
}

/** An answered handoff's work ended: a successful turn on it is still the chat's newest, nothing the
 *  chat started runs, and no mail is on its way to wake it on the handoff again. The first end stands. */
export async function closeEndedHandoffs(
  db: OrchestrationDb,
  botId: string,
  {
    sessionId,
    turnId,
    reads,
    requestIds,
    turnMailIds,
    inheritsRuns
  }: {
    sessionId: string
    turnId: string
    reads: Pick<AgentSessionJournalReads, 'input'>
    requestIds: readonly string[]
    /** Mail the ended turn itself took: its send rows may not be retired yet. */
    turnMailIds: ReadonlySet<string>
    inheritsRuns: boolean
  }
): Promise<void> {
  // Only handoffs answered and not yet closed: a later turn on the same acting turn stops here.
  const closing = requestIds.filter((id) => {
    if (db.botRequests.getBotRequest(id)?.purpose !== 'handoff') {
      return false
    }
    const end = db.botRequestOutcomes.getBotRequestOutcomeEnd(id)
    return end?.endedAt === null && (end.outcome === 'answered' || end.outcome === 'posted')
  })
  if (closing.length === 0) {
    return
  }
  // The last await: nothing interleaves below.
  const ownMailIds = new Set([...turnMailIds, ...requestIds])
  if (!(await botChatRests(db, { sessionId, turnId, reads, ownMailIds, inheritsRuns }))) {
    return
  }
  const handles = chatHandles(sessionId)
  for (const id of closing) {
    if (
      !db.botRequestOutcomes.hasOpenChildBotRequest({
        fromBotId: botId,
        fromHandles: handles,
        parentId: id
      })
    ) {
      db.botRequestOutcomes.recordBotHandoffEnded(id)
    }
  }
}
