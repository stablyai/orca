/** When the work on a bot handoff ends. */

import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { orchestrationReader } from '../../../../orchestration/db/reader-worker/orchestration-reader-client'
import type { AgentSessionJournalReads } from '../../../../../native-chat/agent-session-journal/journal-reads'
import { hasPendingFollowUpMail } from '../../../../orchestration/mailbox/questions/question-reconcile'
import { chatHandles, sessionMailboxes } from './bot-status-waiting-ask'
import { canonicalOrcaSessionId } from '../../../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import { isOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'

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

export type HandoffRecovery = {
  otherReports: string[]
  current: () => boolean
  /** Previously answered handoffs whose end was superseded, or deferred for a paired-server check. */
  answered?: string[]
  /** Left open over a day ago: settled without asking their senders to redo the work. */
  old?: string[]
  /** Settling this turn's own requests after an off-thread remote-work check. */
  checkOwn?: boolean
}

type VersionSnap = { stamp?: unknown; remote?: unknown } | undefined

/** Fast-path own-turn settlement when no open paired-server link exists; returns true when an
 *  open remote link requires checking remote work on the reader thread first. */
async function settleOwnWithoutRemoteLinks({
  requestIds,
  closing,
  reads,
  turnId,
  localBusy,
  version,
  hasFollowUp,
  closeReady,
  settle
}: {
  requestIds: readonly string[]
  closing: readonly string[]
  reads: Pick<AgentSessionJournalReads, 'input'>
  turnId: string
  localBusy: () => boolean
  version: (exclude?: string | null) => VersionSnap
  hasFollowUp: () => boolean
  closeReady: () => void
  settle: (ids: readonly string[]) => Promise<'stale' | void>
}): Promise<boolean> {
  if (requestIds.length === 0) {
    return false
  }
  let checkedRemote = false
  if (closing.length > 0 && (await atLatestTurnEnd(reads, turnId, 'close')) && !localBusy()) {
    const snap = version()
    if (snap !== undefined) {
      checkedRemote = true
      if (snap.remote === 1) {
        return true
      }
      if (!hasFollowUp()) {
        closeReady()
      }
    }
  }
  if (requestIds.length <= closing.length) {
    return false
  }
  if (!checkedRemote && version(null)?.remote === 1) {
    return !localBusy()
  }
  // Never delay this turn's own requests on the reader or on a second journal read.
  await settle(requestIds)
  return false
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
    inheritsRuns
  }: {
    sessionId: string
    turnId: string
    reads: Pick<AgentSessionJournalReads, 'input'>
    workerReports: string[]
    requestIds: readonly string[]
    /** Mail the ended turn itself took: its send rows may not be retired yet. */
    turnMailIds: ReadonlySet<string>
    inheritsRuns: boolean
  },
  settle: (ids: readonly string[], recovery?: HandoffRecovery) => Promise<'stale' | void>
): Promise<void> {
  // Only handoffs answered and not yet closed: a later turn on the same acting turn stops here.
  const closing = requestIds.filter((id) => {
    if (db.botRequests.getBotRequest(id)?.purpose !== 'handoff') {
      return false
    }
    const end = db.botRequestOutcomes.getBotRequestOutcomeEnd(id)
    return end?.endedAt === null && (end.outcome === 'answered' || end.outcome === 'posted')
  })
  const own = [...turnMailIds, ...requestIds]
  const ignore = JSON.stringify(own)
  const handles = chatHandles(sessionId)
  // A reserved card may wake this chat again. Reject a worker snapshot across local or external writes.
  const version = (exclude: string | null = ignore): VersionSnap =>
    db.db
      .prepare(
        `SELECT total_changes() || ':' || data_version AS stamp,
                EXISTS (SELECT 1 FROM remote_run_links INDEXED BY idx_remote_run_links_open
                  WHERE state = 'open') AS remote
         FROM pragma_data_version
         WHERE ?2 IS NULL OR NOT EXISTS (SELECT 1 FROM structured_mail_sends WHERE session_id = ?1
           AND message_id NOT IN (SELECT value FROM json_each(?2)))`
      )
      .get(sessionId, exclude)
  const localBusy = () => botChatWorking(db, sessionId, inheritsRuns)
  const hasFollowUp = () => hasPendingFollowUpMail(db, sessionMailboxes(db, handles), own)
  const openOwnedClosing = () =>
    closing.filter(
      (id) =>
        !db.botRequestOutcomes.hasOpenChildBotRequest({
          fromBotId: botId,
          fromHandles: handles,
          parentId: id
        })
    )
  let ownPending = await settleOwnWithoutRemoteLinks({
    requestIds,
    closing,
    reads,
    turnId,
    localBusy,
    version,
    hasFollowUp,
    closeReady: () => {
      const ready = openOwnedClosing()
      if (ready.length > 0) {
        db.botRequestOutcomes.recordBotHandoffsEnded(ready)
      }
    },
    settle
  })
  try {
    // A cold reader often spans unrelated writes. Allow up to three quick rechecks on the warm thread.
    for (let attempt = 0; attempt < 4; attempt++) {
      // Only the reader knows which reserved messages belong to unrelated work.
      const before = version(null)?.stamp
      const result = await orchestrationReader().read(db, 'workerHandoffs', {
        botId,
        handles,
        reports: workerReports,
        ...(ownPending ? { checkRemote: true } : {})
      })
      if (!result) {
        return
      }
      const ids = result.ids.filter((id) => !own.includes(id))
      const answered = result.answered?.filter((id) => !own.includes(id))
      if (ownPending) {
        const ownCurrent = () => version(null)?.stamp === before
        if (!ownCurrent()) {
          continue
        }
        const ownClosing =
          closing.length > 0 && !localBusy() && version()?.stamp !== undefined && !hasFollowUp()
            ? openOwnedClosing()
            : []
        if (
          (await settle(requestIds, {
            answered: ownClosing.length > 0 ? ownClosing : undefined,
            otherReports: [],
            current: ownCurrent,
            checkOwn: true
          })) === 'stale'
        ) {
          continue
        }
        ownPending = false
        if (ids.length === 0 && !answered?.length) {
          return
        }
        continue
      }
      if (ids.length === 0 && !answered?.length) {
        return
      }
      if ((workerReports.length === 0 || result.answered !== undefined) && hasFollowUp()) {
        return
      }
      const exclude = JSON.stringify([...own, ...result.otherReports])
      const after = version(exclude)?.stamp
      // A reservation landing during the read may itself be unrelated mail.
      if (after === undefined && version(null)?.stamp === before) {
        return
      }
      const current = () => version(exclude)?.stamp === before
      if (
        after === before &&
        (await settle(ids, {
          answered,
          old: result.old,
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
