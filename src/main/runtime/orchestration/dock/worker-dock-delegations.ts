// Handoff mail from one chat to another, kept as the newest mail per pair (both /clear roots), so the
// sender's island can show the work running in the chat it handed work to. Written in the mail's own
// savepoint; bot handoffs from before this existed are backfilled once, in bounded pages.
import type { OrchestrationDb } from '../db/orchestration-db'
import { ORCA_SESSION_ADDRESS_PREFIX } from '#shared/agent-session/identity/orca-session-address-prefix'
import { parseOrcaSessionAddress } from '../../../../shared/agent-session/identity/orca-session-address'
import { currentRunCoordinatorOrcaSessionId } from '../db/runs/run-coordinator-orca-session'
import { workerSeatGrabSql } from '../db/runs/run-coordinator-mail-routing'
import { runLifecycleWriteTransaction } from '../db/lifecycle-write-transaction-runner'
import { exposeUtcTimestamp } from '../db/utc-timestamp'
import { readAgentSessionRecordStore } from '../addressing/session-lineage/structured-session-lineage'
import { workerDockSourceOfSession } from './worker-dock-source'

/** How long after its newest handoff a relation keeps the sender's island watching. */
export const WORKER_DOCK_RELATION_WINDOW_MS = 24 * 60 * 60_000
/** A relation this old goes, unless a worker it counts still runs. */
export const WORKER_DOCK_RELATION_RETENTION_MS = 30 * 24 * 60 * 60_000
const PRUNE_EVERY_MS = 60 * 60_000
/** Earlier bot requests read per backfill page, newest first; each page commits on its own. */
export const WORKER_DOCK_BACKFILL_PAGE = 500

/** Whether a Dispatch was started for a handoff mail of the relation's sender. */
export const workerDockHandedOverSql = (relation: string, dispatch: string) =>
  `EXISTS (SELECT 1 FROM messages handoff WHERE handoff.id = ${dispatch}.handoff_message_id
     AND handoff.from_handle = '${ORCA_SESSION_ADDRESS_PREFIX}' || ${relation}.source)`

/** Running workers of a relation's target that the relation counts (before aging, which is JS's). */
export const workerDockRelationWorkersSql = (relation: string) => `
  SELECT f.dispatch_id FROM worker_dock_facts f INDEXED BY worker_dock_source_state_time
  JOIN dispatch_contexts c ON c.id = f.dispatch_id
  WHERE f.source = ${relation}.target AND f.state IN ('starting', 'ready', 'stopping')
    AND ${workerDockHandedOverSql(relation, 'c')}`

export type WorkerDockDelegationMail = {
  from: string
  to: string
  type?: string
  /** The chat the sender addressed, before routing rewrote `to` to its Run or Dispatch mailbox. */
  addressedSession?: string
  /** False for mail that fans out to a group: it never records a handoff to one chat. */
  delegation?: boolean
}

/** A routed mail's mailbox, with the chat the sender addressed before routing rewrote it. */
export function handoffMailbox(
  recipient: { to: string; runId: string | undefined },
  address: string
): { to: string; runId: string | undefined; addressedSession?: string } {
  const addressedSession = parseOrcaSessionAddress(address)
  return {
    to: recipient.to,
    runId: recipient.runId,
    ...(addressedSession ? { addressedSession } : {})
  }
}

function root(sessionId: string | null | undefined): string | null {
  return sessionId ? workerDockSourceOfSession(sessionId) : null
}

/** The chat a stored recipient names: a session, a Dispatch's assignee, or a local Run's coordinator. */
export function storedRecipient(db: OrchestrationDb, to: string): string | null {
  const session = parseOrcaSessionAddress(to)
  if (session) {
    return session
  }
  if (to.startsWith('dispatch:')) {
    const id = to.slice('dispatch:'.length)
    return db.federatedDispatches.getFederatedDispatch(id)
      ? null
      : (db.dispatches.getDispatchContextById(id)?.assignee_orca_session_id ?? null)
  }
  if (!to.startsWith('run:')) {
    return null
  }
  const run = db.runs.getRun(to.slice('run:'.length))
  if (!run || run.legacy || run.home_database !== 'this_database') {
    return null
  }
  // Resolved as the mail is stored, so the current coordinator is the one the mail reached.
  const current = currentRunCoordinatorOrcaSessionId(run)
  if (current) {
    return current
  }
  // A terminal now coordinates it: its former chats are not who the mail reached.
  if (run.coordinator_handle !== null || run.coordinator_pane_key !== null) {
    return null
  }
  const aliases = db.db
    .prepare(
      `SELECT rc.terminal_handle FROM run_coordinator_handles rc
       WHERE rc.run_id = ? AND rc.terminal_handle LIKE 'orca_session_id:%' AND NOT ${workerSeatGrabSql('rc')}`
    )
    .all(run.id)
    .flatMap((row) => parseOrcaSessionAddress(String(row.terminal_handle)) ?? [])
  const roots = new Set(aliases.map((alias) => workerDockSourceOfSession(alias)))
  // Several chats once coordinated it: never guess which one the mail meant.
  return roots.size === 1 ? aliases[0]! : null
}

function upsert(
  db: OrchestrationDb,
  source: string,
  target: string,
  at: number,
  messageId: string
): boolean {
  const written = db.db
    .prepare(
      `INSERT INTO worker_dock_delegations(source, target, last_at, message_id) VALUES (?, ?, ?, ?)
       ON CONFLICT(source, target) DO UPDATE SET last_at = excluded.last_at, message_id = excluded.message_id
       WHERE excluded.last_at >= worker_dock_delegations.last_at`
    )
    .run(source, target, at, messageId)
  // An older repeat of a pair leaves the newer relation as it was: nothing for anyone to re-read.
  return Number(written.changes) > 0
}

/** Records that a chat starts a worker for a handoff, in the start's own transaction. The pair can be
 *  missing: pruned since, or the handoff moved to a Home Chat that replaced the one it was sent to. */
export function recordHandoffWorker(
  db: OrchestrationDb,
  handoffMessageId: string | null,
  startedBy: string | null
): void {
  const handoff = handoffMessageId ? db.inbox.getMessageById(handoffMessageId) : undefined
  const source = handoff && root(parseOrcaSessionAddress(handoff.from_handle))
  const target = root(startedBy)
  if (handoff && source && target && source !== target) {
    const at = Date.parse(exposeUtcTimestamp(handoff.created_at) ?? '')
    upsert(db, source, target, at || 0, handoff.id)
    // However old the handoff is, its sender's island looks again.
    db.workerDockSources?.invalidate(source)
  }
}

const pruned = new WeakMap<OrchestrationDb, Map<string, number>>()

/** Old relations go, at most hourly per chat, unless a worker they count still runs. */
function prune(db: OrchestrationDb, source: string, now: number): void {
  let bySource = pruned.get(db)
  if (!bySource) {
    bySource = new Map()
    pruned.set(db, bySource)
  }
  if (now - (bySource.get(source) ?? 0) < PRUNE_EVERY_MS) {
    return
  }
  bySource.set(source, now)
  db.db
    .prepare(
      `DELETE FROM worker_dock_delegations WHERE source = ? AND last_at < ?
       AND NOT EXISTS (${workerDockRelationWorkersSql('worker_dock_delegations')})`
    )
    .run(source, now - WORKER_DOCK_RELATION_RETENTION_MS)
}

/** Records a stored handoff mail; returns the sender's root when a relation was written. */
export function recordWorkerDockDelegation(
  db: OrchestrationDb,
  mail: WorkerDockDelegationMail,
  messageId: string,
  now = Date.now()
): string | null {
  if (mail.type !== 'handoff' || mail.delegation === false) {
    return null
  }
  const source = root(parseOrcaSessionAddress(mail.from))
  const target = root(mail.addressedSession ?? storedRecipient(db, mail.to))
  if (!source || !target || source === target) {
    return null
  }
  upsert(db, source, target, now, messageId)
  prune(db, source, now)
  return source
}

const backfilled = new WeakMap<OrchestrationDb, boolean>()

type BackfillScan = { next: number; cutoff: string; done: boolean }

function readBackfillScan(db: OrchestrationDb): BackfillScan | undefined {
  const row = db.db
    .prepare(
      'SELECT next_rowid, cutoff, done FROM worker_dock_delegation_backfill_scan WHERE id = 1'
    )
    .get()
  return row
    ? { next: Number(row.next_rowid), cutoff: String(row.cutoff), done: Number(row.done) === 1 }
    : undefined
}

/** Whether the one-time backfill of earlier bot handoff mail has read its last page. */
export function workerDockDelegationsBackfilled(db: OrchestrationDb): boolean {
  let done = backfilled.get(db)
  if (done === undefined) {
    done = readBackfillScan(db)?.done === true
    if (done) {
      backfilled.set(db, true)
    }
  }
  return done
}

/** Whether a first backfill page has committed: later pages run only on later turns (the wake's). */
export function workerDockDelegationsBackfillStarted(db: OrchestrationDb): boolean {
  return workerDockDelegationsBackfilled(db) || readBackfillScan(db) !== undefined
}

/**
 * Backfills relations from bot handoff mail of the 30 days before the backfill started, one page of
 * at most WORKER_DOCK_BACKFILL_PAGE bot requests per call (newest first, by rowid, no index to build;
 * every request is read once, older ones skipped, since request times need not follow rowid order),
 * as its own committed transaction; the cursor is stored with the page, so a page is never read twice
 * and the scan resumes after a restart. Mail stored after it started is recorded live. Only bot
 * requests: one is always mailed to one chat, so no group fan-out (which stores ordinary mail with no
 * group marker) can come back as a handoff. A Run-addressed mail is skipped: who coordinated that Run
 * then is not recorded. Returns the chats whose islands should look again, or null when no page ran
 * (already done, lineage not loaded yet, or inside a transaction); workerDockDelegationsBackfilled
 * says whether pages remain.
 */
export function backfillWorkerDockDelegations(
  db: OrchestrationDb,
  now = Date.now()
): string[] | null {
  if (
    workerDockDelegationsBackfilled(db) ||
    db.db.isTransaction ||
    readAgentSessionRecordStore() === null
  ) {
    return null
  }
  // The pairs this page wrote, each once: at most one page's worth.
  const written = new Map<string, [string, string]>()
  let done = false
  let wake: string[] = []
  runLifecycleWriteTransaction(db.db, 'worker_dock_delegations_backfill', () => {
    if (!readBackfillScan(db)) {
      // Everything stored from here on is recorded live, so the scan starts below the newest request.
      db.db
        .prepare(
          `INSERT INTO worker_dock_delegation_backfill_scan (id, next_rowid, cutoff)
           VALUES (1, (SELECT COALESCE(max(rowid), 0) + 1 FROM bot_requests), datetime(?, 'unixepoch', '-30 days'))`
        )
        .run(Math.floor(now / 1000))
    }
    const scan = readBackfillScan(db)!
    const page = db.db
      .prepare(
        `SELECT r.rid, r.purpose, r.requested_at, m.id, m.type, m.from_handle, m.to_handle, m.created_at
         FROM (SELECT rowid AS rid, message_id, purpose, created_at AS requested_at FROM bot_requests
               WHERE rowid < ? ORDER BY rowid DESC LIMIT ${WORKER_DOCK_BACKFILL_PAGE}) r
         LEFT JOIN messages m ON m.id = r.message_id`
      )
      .all(scan.next)
    let next = scan.next
    for (const row of page) {
      next = Math.min(next, Number(row.rid))
      // Both are SQLite datetime() text, so they compare in time order.
      if (String(row.requested_at) <= scan.cutoff) {
        continue
      }
      const to = String(row.to_handle)
      if (row.purpose !== 'handoff' || row.type !== 'handoff' || to.startsWith('run:')) {
        continue
      }
      const source = root(parseOrcaSessionAddress(String(row.from_handle)))
      const target = root(storedRecipient(db, to))
      const at = Date.parse(exposeUtcTimestamp(String(row.created_at)) ?? '')
      if (
        source &&
        target &&
        source !== target &&
        Number.isFinite(at) &&
        upsert(db, source, target, at, String(row.id))
      ) {
        written.set(`${source}\n${target}`, [source, target])
      }
    }
    // Request times are wall-clock stamps, not ordered by rowid, so no page of old requests can end
    // the scan early: it reads down to the first request (old ones are skipped above).
    done = page.length < WORKER_DOCK_BACKFILL_PAGE
    db.db
      .prepare(
        'UPDATE worker_dock_delegation_backfill_scan SET next_rowid = ?, done = ? WHERE id = 1'
      )
      .run(next, done ? 1 : 0)
    // Inside the page's transaction, so a failed lookup rolls the page and its cursor back too. A
    // chat looks again when a pair this page wrote is young or counts a worker (before aging). Only
    // those pairs: the chat's other relations did not change. One primary-key lookup per written pair.
    wake = db.db
      .prepare(
        `SELECT DISTINCT d.source FROM json_each(?) pairs
         JOIN worker_dock_delegations d
           ON d.source = json_extract(pairs.value, '$[0]') AND d.target = json_extract(pairs.value, '$[1]')
         WHERE d.last_at > ? OR EXISTS (${workerDockRelationWorkersSql('d')})`
      )
      .all(JSON.stringify([...written.values()]), now - WORKER_DOCK_RELATION_WINDOW_MS)
      .map((row) => String(row.source))
  })
  backfilled.set(db, done)
  return wake
}
