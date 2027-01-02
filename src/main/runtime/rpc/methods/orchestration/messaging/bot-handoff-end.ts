/** When the work on a bot handoff ends. */

import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { orchestrationReader } from '../../../../orchestration/db/reader-worker/orchestration-reader-client'
import type { AgentSessionJournalReads } from '../../../../../native-chat/agent-session-journal/journal-reads'
import { hasPendingFollowUpMail } from '../../../../orchestration/mailbox/questions/question-reconcile'
import { botRequestRecord } from './bot-request-record'
import { chatHandles, sessionMailboxes } from './bot-status-waiting-ask'
import { canonicalOrcaSessionId } from '../../../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import { answeredOnCard } from '../../../../../bots/requests/bot-request-view'
import { writeInChat } from '../../../../../bots/chats/bot-chat-status-line'
import { isBotAnswerTo } from './bot-request-answer'
import {
  isOrcaSessionId,
  parseOrcaSessionAddress
} from '#shared/agent-session/identity/orca-session-address'

// The partial idx_dispatch_active_creator_orca_session holds only running dispatches, keyed by
// creator: the check seeks this chat's own, reading neither its finished ones nor other chats'.
const ACTIVE_DISPATCH_SQL = `SELECT 1 FROM dispatch_contexts INDEXED BY idx_dispatch_active_creator_orca_session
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

/** Between turns, and this turn is still the newest. */
export async function atLatestTurnEnd(
  reads: Pick<AgentSessionJournalReads, 'input'>,
  turnId: string,
  purpose: 'close' | 'recover'
): Promise<boolean> {
  const { results } = await reads.input({
    kind: 'batch',
    reads: [
      { kind: 'newest-turn' },
      { kind: 'pending-submissions' },
      ...(purpose === 'recover' ? [{ kind: 'waiting-person' } as const] : [])
    ]
  })
  const [newest, pending, waiting] = results
  return (
    newest?.kind === 'newest-turn' &&
    pending?.kind === 'pending-submissions' &&
    newest.turn?.turnId === turnId &&
    newest.turn.state !== 'running' &&
    pending.submissions.length === 0 &&
    (purpose === 'close' || (waiting?.kind === 'waiting-person' && !waiting.answer))
  )
}

/** A handoff passed on for a request that has ended, so its sender no longer waits on it. */
export function passedOnForEnded(db: OrchestrationDb, id: string): boolean {
  const record = botRequestRecord(db, id)
  return (
    record?.answersRequest !== undefined &&
    !record.group &&
    db.botRequestOutcomes.getBotRequestOutcome(record.answersRequest) !== null
  )
}

export type HandoffRecovery = {
  otherReports: string[]
  current: () => boolean
  /** Previously answered handoffs whose end was superseded. */
  answered?: string[]
  /** Left open over a day ago, or passed on for an ended request: settled without telling their senders. */
  old?: string[]
}

/** End answered handoffs, settle the turn's own requests, then recover displaced handoffs. */
export async function finishBotHandoffs(
  db: OrchestrationDb,
  botId: string,
  {
    sessionId,
    turnId,
    reads,
    workerReports,
    requestIds,
    turnMailIds,
    inheritsRuns,
    quietHome
  }: {
    sessionId: string
    turnId: string
    reads: Pick<AgentSessionJournalReads, 'input'>
    workerReports: string[]
    requestIds: readonly string[]
    /** Mail the ended turn itself took: its send rows may not be retired yet. */
    turnMailIds: ReadonlySet<string>
    inheritsRuns: boolean
    quietHome: boolean
  },
  settle: (ids: readonly string[], recovery?: HandoffRecovery) => Promise<'stale' | void>
): Promise<void> {
  // Only handoffs not yet closed: a later turn on the same acting turn stops here.
  const closing = requestIds.filter((id) => {
    if (db.botRequests.getBotRequest(id)?.purpose !== 'handoff') {
      return false
    }
    const end = db.botRequestOutcomes.getBotRequestOutcomeEnd(id)
    return end
      ? end.endedAt === null && (end.outcome === 'answered' || end.outcome === 'posted')
      : passedOnForEnded(db, id)
  })
  const own = [...turnMailIds, ...requestIds]
  const ignore = JSON.stringify(own)
  const handles = chatHandles(sessionId)
  // A reserved card may wake this chat again. Reject a worker snapshot across local or external writes.
  const state = (exclude: string | null) =>
    db.db
      .prepare(
        `SELECT total_changes() || ':' || data_version AS stamp,
           EXISTS (SELECT 1 FROM remote_run_links INDEXED BY idx_remote_run_links_open
             WHERE state = 'open') AS linked
         FROM pragma_data_version
         WHERE ?2 IS NULL OR NOT EXISTS (SELECT 1 FROM structured_mail_sends WHERE session_id = ?1
           AND message_id NOT IN (SELECT value FROM json_each(?2)))`
      )
      .get(sessionId, exclude)
  const version = (exclude: string | null = ignore) => state(exclude)?.stamp
  // A held request settles on a later clean turn once the chat is idle, such as the one the server's
  // report, failure or unlinking wakes. A failed check alone must not hold it: nothing would wake the chat.
  if (requestIds.length > 0 && state(null)?.linked === 1) {
    const remote = await orchestrationReader()
      .read(db, 'remoteWorkPending', { handles })
      .catch((error: unknown) => {
        console.warn('[bots] could not check paired-server work', turnId, error)
        return false
      })
    // A turn that started during the check may continue this request.
    if (remote || !(await atLatestTurnEnd(reads, turnId, 'close'))) {
      return
    }
  }
  if (
    closing.length > 0 &&
    (await atLatestTurnEnd(reads, turnId, 'close')) &&
    !botChatWorking(db, sessionId, inheritsRuns) &&
    version() !== undefined &&
    !hasPendingFollowUpMail(db, sessionMailboxes(db, handles), own)
  ) {
    for (const id of closing) {
      if (
        !db.botRequestOutcomes.hasOpenChildBotRequest({
          fromBotId: botId,
          fromHandles: handles,
          parentId: id
        })
      ) {
        // Ignored for an answered one.
        db.botRequestOutcomes.recordHandoffsUnanswered([id])
        const ended = db.botRequestOutcomes.recordBotHandoffsEnded([id])
        if (ended > 0 && quietHome) {
          const text = siblingHandoffReply(db, botId, handles, id)
          if (text) {
            writeInChat(sessionId, { kind: 'status', text }, 'handoff-reply')
          }
        }
      }
    }
  }
  // Without open paired-server links, this turn's own unanswered requests settle with no further journal read.
  await settle(requestIds)
  try {
    // A cold reader often spans unrelated writes. Allow up to three quick rechecks on the warm thread.
    for (let attempt = 0; attempt < 4; attempt++) {
      // Only the reader knows which reserved messages belong to unrelated work.
      const before = version(null)
      const idle = !hasPendingFollowUpMail(db, sessionMailboxes(db, handles), own)
      const result = await orchestrationReader().read(db, 'workerHandoffs', {
        botId,
        handles,
        reports: workerReports,
        idle,
        own
      })
      if (!result) {
        return
      }
      const ids = result.ids.filter((id) => !own.includes(id))
      const answered = result.answered?.filter((id) => !own.includes(id))
      if (ids.length === 0 && !answered?.length) {
        return
      }
      const exclude = JSON.stringify([...own, ...result.otherReports])
      const after = version(exclude)
      // A reservation landing during the read may itself be unrelated mail.
      if (after === undefined && version(null) === before) {
        return
      }
      const current = () => version(exclude) === before
      if (
        after === before &&
        (await settle(ids, {
          answered,
          old: [...(result.old ?? []), ...ids.filter((id) => passedOnForEnded(db, id))],
          otherReports: result.otherReports,
          current
        })) !== 'stale'
      ) {
        return
      }
    }
    console.warn('[bots] handoff changed during recovery', turnId)
  } catch (error) {
    console.warn('[bots] could not recover handoffs', turnId, error)
  }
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
    .findLast(
      (reply) =>
        reply.reply_to === id &&
        reply.from_handle === request.to_handle &&
        isBotAnswerTo(reply.payload, id)
    )
  return answer?.body ?? null
}
