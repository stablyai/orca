/** When an answered handoff's work ended, so the sender's dock stops counting the bot's later,
 *  unrelated workers for it. */

import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { AgentSessionJournalReads } from '../../../../../native-chat/agent-session-journal/journal-reads'
import { hasPendingFollowUpMail } from '../../../../orchestration/mailbox/questions/question-reconcile'
import { chatHandles, sessionMailboxes } from './bot-status-waiting-ask'
import { canonicalOrcaSessionId } from '../../../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import { isOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import { ORCA_SESSION_ADDRESS_PREFIX } from '../../../../../../shared/agent-session/identity/orca-session-address-prefix'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { ensureSenderRecords, tellSender } from './bot-request-sender-notice'
import { readAgentSessionRecordStore } from '../../../../orchestration/addressing/session-lineage/structured-session-lineage'
import { hasDeliverableFollowUpMail } from '../../../../orchestration/mailbox/questions/question-reconcile'
import { handoffCanSettle } from './bot-handoff-settle-rules'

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
    return
  }
  if (botChatWorking(db, sessionId, inheritsRuns)) {
    return
  }
  const own = new Set([...turnMailIds, ...requestIds])
  // A card reserved for this chat that this turn didn't take opens a later turn on the handoff.
  const held = db.db
    .prepare('SELECT message_id FROM structured_mail_sends WHERE session_id = ?')
    .all(sessionId)
  if (held.some(({ message_id }) => typeof message_id === 'string' && !own.has(message_id))) {
    return
  }
  const handles = chatHandles(sessionId)
  if (hasPendingFollowUpMail(db, sessionMailboxes(db, handles), [...own])) {
    return
  }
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

/** After a request gets an outcome: settle open chain-child handoffs whose recipient already ended
 *  its turn without answering and is idle, with no open children or follow-up mail holding it.
 *  Every guard is re-read after the awaited sender-record setup, before the sender is told. */
export async function settleChainChildren(
  runtime: OrcaRuntimeService,
  parentId: string
): Promise<void> {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  if (db.botRequestOutcomes.getBotRequestOutcome(parentId) === null) {
    return
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the SELECT returns these two TEXT columns.
  const children = db.db
    .prepare(
      `SELECT r.message_id, r.to_bot_id FROM open_bot_requests obr
       CROSS JOIN bot_requests r ON r.message_id = obr.message_id
       LEFT JOIN bot_request_outcomes o ON o.message_id = r.message_id
       WHERE r.purpose = 'handoff' AND o.message_id IS NULL
         AND json_extract(r.record, '$.answersRequest') = ?`
    )
    .all(parentId) as { message_id: string; to_bot_id: string }[]
  for (const child of children) {
    const initial = db.inbox.getMessageById(child.message_id)
    if (!initial) {
      continue
    }
    await ensureSenderRecords(runtime, [initial])
    // Re-read after the await: the child may have been answered or its recipient may have started.
    const message = db.inbox.getMessageById(child.message_id)
    const request = db.botRequests.getBotRequest(child.message_id)
    if (!message || !request || db.botRequestOutcomes.getBotRequestOutcome(child.message_id) !== null) {
      continue
    }
    const target = message.to_handle.startsWith(ORCA_SESSION_ADDRESS_PREFIX)
      ? message.to_handle.slice(ORCA_SESSION_ADDRESS_PREFIX.length)
      : message.to_handle
    const handles = chatHandles(target)
    const recipientTurnOpen =
      readAgentSessionRecordStore()?.getRecord(target)?.lastTurn?.state === 'open'
    const hasOpenChild = db.botRequestOutcomes.hasOpenChildBotRequest({
      fromBotId: child.to_bot_id,
      fromHandles: handles,
      parentId: child.message_id
    })
    const hasDeliverableFollowUp = hasDeliverableFollowUpMail(
      db,
      sessionMailboxes(db, handles),
      [child.message_id]
    )
    if (
      !handoffCanSettle({
        read: message.read === 1,
        recipientTurnOpen,
        hasActiveWorker: botChatWorking(db, target),
        hasOpenChild,
        hasDeliverableFollowUp
      })
    ) {
      continue
    }
    tellSender(runtime, db, message, 'unanswered', 'ended')
  }
}
