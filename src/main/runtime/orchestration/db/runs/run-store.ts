import { OrchestrationStore } from '../orchestration-store'
import { OrchestrationError } from '../../orchestration-error'
import { dropReaderlessRunQuestions } from '../questions/readerless-run-questions'
import { REMOTE_DISPATCH_SETTLED_SQL } from '../questions/question-states-read'
import type { RunRow } from '../orchestration-records'
import {
  mailboxAddressOf,
  runBoundToCoordinator,
  runCoordinatorKey,
  type OrchestrationCoordinatorKey
} from '../../addressing/orchestration-caller-identity'
import { ORCHESTRATION_RUN_PAGE_LIMIT } from '#shared/orchestration/orchestration-run-pagination'
import {
  isEquivalentPaneKey,
  RUN_PANE_KEY_MATCH_SUFFIX_SQL,
  paneKeyMatchSuffix
} from '../pane-key-match'
import { generateId } from '../generated-id'
import type { OrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import { exposeRunTimestamps, exposeUtcTimestamp } from '../utc-timestamp'
import { encodeRunListCursor, decodeRunListCursor } from '../run-list-cursor'
import type { RunListPage } from '../run-list-page'
import { RUN_COLUMN_LIST } from '../row-column-lists'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { workerSeatGrabSql } from './run-coordinator-mail-routing'

export type LegacyAdoptedMailboxOwner = {
  runId: string
  terminalHandle: string
}

// Hoist explicit projections so per-publish queries hit the statement cache.
const RUN_BY_ID_SQL = `SELECT ${RUN_COLUMN_LIST} FROM runs WHERE id = ?`
const RUNS_BOUND_TO_PANE_SQL = `SELECT ${RUN_COLUMN_LIST} FROM runs
         WHERE coordinator_pane_key IS NOT NULL AND legacy = 0
           AND ${RUN_PANE_KEY_MATCH_SUFFIX_SQL} = ?
         ORDER BY rowid DESC`
// Only Runs whose mailbox has unread mail undelivered or held by a pointer reservation (getMailboxesWithPointerWork).
const RUNS_WITH_POINTER_WORK_BOUND_TO_PANE_SQL = `SELECT id, coordinator_pane_key FROM runs
         WHERE coordinator_pane_key IS NOT NULL AND legacy = 0
           AND ${RUN_PANE_KEY_MATCH_SUFFIX_SQL} = ?
           AND EXISTS (SELECT 1 FROM messages
             WHERE to_handle = 'run:' || runs.id AND read = 0
               AND delivery_contract = 'current_delivery'
               AND (delivered_at IS NULL OR pointer_enter_pending > 0))
         ORDER BY rowid DESC`
// Predicates match the partial indexes idx_runs_current_pane_exact/_leaf (created on every open).
const CURRENT_RUN_FOR_EXACT_PANE_SQL = `SELECT ${RUN_COLUMN_LIST} FROM runs
         WHERE legacy = 0 AND coordinator_pane_key IS NOT NULL AND coordinator_pane_key = ?
         ORDER BY rowid DESC LIMIT 1`
const CURRENT_RUN_FOR_PANE_LEAF_SQL = `SELECT ${RUN_COLUMN_LIST} FROM runs
         WHERE legacy = 0 AND coordinator_pane_key IS NOT NULL
           AND instr(coordinator_pane_key, ':') > 1
           AND ${RUN_PANE_KEY_MATCH_SUFFIX_SQL} = ?
         ORDER BY rowid DESC LIMIT 1`
// Empty-table statistics can outlive thousands of Runs. A coordinator session is selective.
const RUNS_BOUND_TO_SESSION_SQL = `SELECT ${RUN_COLUMN_LIST} FROM runs
         WHERE legacy = 0 AND unlikely(coordinator_orca_session_id = +?)
         ORDER BY rowid DESC`
// Use one query to preserve newest-first rowid order across pane and session matches; filter identity in JavaScript.
const RUNS_BOUND_TO_COORDINATOR_SQL = `SELECT ${RUN_COLUMN_LIST} FROM runs
         WHERE legacy = 0 AND (
           (coordinator_pane_key IS NOT NULL AND ${RUN_PANE_KEY_MATCH_SUFFIX_SQL} = +?)
           OR coordinator_orca_session_id = +?
         )
         ORDER BY rowid DESC`

type RunCoordinatorParams = {
  objective: string
  coordinatorHandle: string | null
  coordinatorPaneKey: string | null
  /** The coordinator's bare Orca session id when it is a structured session; see orca-session-address. */
  coordinatorOrcaSessionId?: OrcaSessionId | null
}

const TITLE_SQL = `NULLIF(TRIM(COALESCE(NULLIF(TRIM(t.display_name), ''), t.task_title)), '')`
const CLOSE_BLOCKERS_SQL = `SELECT 'worker' AS kind, 'dispatch:' || d.id || COALESCE(' ("' || ${TITLE_SQL} || '")', '') AS label FROM dispatch_contexts d LEFT JOIN tasks t ON t.id = d.task_id AND t.run_id = d.run_id WHERE d.run_id = ?1 AND d.status IN ('pending', 'dispatched')
  UNION ALL SELECT 'worker', 'dispatch:' || rd.dispatch_id || COALESCE(' ("' || ${TITLE_SQL} || '")', '') FROM remote_dispatches rd LEFT JOIN tasks t ON t.id = rd.task_id AND t.run_id = rd.run_id WHERE rd.run_id = ?1 AND rd.status IN ('pending', 'dispatched') AND rd.task_settled_here = 0
  UNION ALL SELECT 'worker', 'task:' || rp.task_id || COALESCE(' ("' || ${TITLE_SQL} || '")', '') FROM remote_run_links l JOIN remote_placements rp ON rp.conversation_id = l.conversation_id LEFT JOIN tasks t ON t.id = rp.task_id AND t.run_id = l.run_id WHERE l.run_id = ?1 AND l.state = 'open' AND rp.state = 'reserved'
  UNION ALL SELECT 'question', q.message_id || ' (dispatch:' || q.dispatch_id || ')' FROM question_threads q WHERE q.run_id = ?1 AND q.status = 'pending'
  UNION ALL SELECT 'question', rq.message_id || ' (dispatch:' || rq.dispatch_id || ')' FROM remote_owned_questions rq WHERE rq.run_id = ?1 AND rq.ended IS NULL AND NOT EXISTS (SELECT 1 FROM remote_dispatches rd WHERE rd.dispatch_id = rq.dispatch_id AND (${REMOTE_DISPATCH_SETTLED_SQL}))
  UNION ALL SELECT 'question', 'gate:' || g.id || ' (task:' || g.task_id || ')' FROM decision_gates g WHERE g.run_id = ?1 AND g.status = 'pending'`

export function assertRunOpen(run: Pick<RunRow, 'id' | 'closed_at'> | undefined): void {
  if (!run?.closed_at) {
    return
  }
  const closedAt = exposeUtcTimestamp(run.closed_at) ?? run.closed_at
  throw new OrchestrationError(
    'run_closed',
    `Run ${run.id} is closed (closed at ${closedAt}). Create a new Run with \`orca orchestration run-create\` instead. No effects were applied.`,
    { effectsApplied: false, runId: run.id, closedAt }
  )
}

export class RunStore extends OrchestrationStore {
  createRun(params: RunCoordinatorParams): RunRow {
    return this.notifyCrewAfter('createRun', params, () => {
      const id = generateId('run')
      this.db.exec('BEGIN IMMEDIATE')
      try {
        this.insertRunRow(id, params)
        this.db.exec('COMMIT')
      } catch (error) {
        this.db.exec('ROLLBACK')
        throw error
      }
      return this.getRun(id) as RunRow
    })
  }

  /** Writes a Run bound to its coordinator inside the caller's transaction. */
  insertRunRow(id: string, params: RunCoordinatorParams): void {
    const coordinator = {
      terminalHandle: params.coordinatorHandle,
      paneKey: params.coordinatorPaneKey,
      orcaSessionId: params.coordinatorOrcaSessionId ?? null
    }
    this.db
      .prepare(
        `INSERT INTO runs (
         id, objective, coordinator_handle, coordinator_pane_key, coordinator_orca_session_id,
         coordinator_orca_session_id_generation, consumer_generation, legacy
       ) VALUES (?, ?, ?, ?, ?, 1, 1, 0)`
      )
      .run(
        id,
        params.objective,
        coordinator.terminalHandle,
        coordinator.paneKey,
        coordinator.orcaSessionId
      )
    const address = mailboxAddressOf(coordinator)
    if (address !== null) {
      this.orchestration.runCoordinatorMail.rememberRunCoordinatorHandle(id, address)
    }
  }

  getRun(id: string): RunRow | undefined {
    const run = this.getRunRaw(id)
    this.orchestration.workerDockSources?.rememberRun(run)
    return run ? exposeRunTimestamps(run) : undefined
  }

  getLegacyAdoptedRunMailboxOwner(): LegacyAdoptedMailboxOwner | null {
    const adoption = this.orchestration.legacyPrincipals.getLegacyAdoption()
    if (!adoption) {
      return null
    }
    const terminalHandle =
      this.orchestration.legacyCoordinatorMail.getUniqueLegacyCoordinatorHandle(
        adoption.adopted_run_id
      )
    return terminalHandle ? { runId: adoption.adopted_run_id, terminalHandle } : null
  }

  getRunMailboxOwnerIdsForHandle(
    terminalHandle: string,
    legacyAdoptedMailboxOwner?: LegacyAdoptedMailboxOwner | null
  ): string[] {
    const runIds = this.db
      .prepare(
        `SELECT coordinator.run_id
       FROM run_coordinator_handles AS coordinator
       JOIN runs ON runs.id = coordinator.run_id AND runs.legacy = 0
       WHERE coordinator.terminal_handle = ? AND NOT ${workerSeatGrabSql('coordinator')}
       ORDER BY coordinator.run_id`
      )
      .all(terminalHandle)
      .flatMap((row) =>
        typeof row === 'object' && row !== null && 'run_id' in row && typeof row.run_id === 'string'
          ? [row.run_id]
          : []
      )
    const adoptedOwner =
      legacyAdoptedMailboxOwner === undefined
        ? this.getLegacyAdoptedRunMailboxOwner()
        : legacyAdoptedMailboxOwner
    if (adoptedOwner?.terminalHandle === terminalHandle) {
      runIds.push(adoptedOwner.runId)
    }
    return [...new Set(runIds)].sort()
  }

  listRuns(params: { limit?: number; cursor?: string } = {}): RunListPage {
    if (params.limit === undefined && params.cursor === undefined) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RUN_COLUMN_LIST names every column of RunRow, enabling statement caching.
      const rows = this.db
        .prepare(`SELECT ${RUN_COLUMN_LIST} FROM runs ORDER BY created_at DESC, id DESC`)
        .all() as RunRow[]
      return { runs: rows.map(exposeRunTimestamps), nextCursor: null }
    }
    const limit = Math.min(
      Math.max(1, params.limit ?? ORCHESTRATION_RUN_PAGE_LIMIT),
      ORCHESTRATION_RUN_PAGE_LIMIT
    )
    const cursor = params.cursor ? decodeRunListCursor(params.cursor) : undefined
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RUN_COLUMN_LIST names every column of RunRow, enabling statement caching.
    const rows = (
      cursor
        ? this.db
            .prepare(
              // A row value seeks the (created_at, id) index; the OR form scans every Run.
              `SELECT ${RUN_COLUMN_LIST} FROM runs
           WHERE (created_at, id) < (?, ?)
           ORDER BY created_at DESC, id DESC
           LIMIT ?`
            )
            .all(cursor.createdAt, cursor.id, limit + 1)
        : this.db
            .prepare(
              `SELECT ${RUN_COLUMN_LIST} FROM runs ORDER BY created_at DESC, id DESC LIMIT ?`
            )
            .all(limit + 1)
    ) as RunRow[]
    const hasMore = rows.length > limit
    const pageRows = hasMore ? rows.slice(0, limit) : rows
    return {
      runs: pageRows.map(exposeRunTimestamps),
      nextCursor: hasMore ? encodeRunListCursor(pageRows.at(-1) as RunRow) : null
    }
  }

  // One indexed seek for the newest equivalent Run: an unparseable key is equivalent only to itself,
  // and a valid pane to any key with a nonempty tab prefix and the same leaf UUID.
  getCurrentRunForPane(paneKey: string): RunRow | undefined {
    const leaf = parsePaneKey(paneKey)?.leafId
    const sql = leaf ? CURRENT_RUN_FOR_PANE_LEAF_SQL : CURRENT_RUN_FOR_EXACT_PANE_SQL
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RUN_COLUMN_LIST projects the schema-owned Run row; the adapter exposes unknown.
    const run = this.db.prepare(sql).get(leaf ?? paneKey) as RunRow | undefined
    return run ? exposeRunTimestamps(run) : undefined
  }

  // The indexed suffix narrows candidates; pane equivalence still checks remints and exact legacy keys.
  runsBoundToPane(paneKey: string): RunRow[] {
    return (
      this.db.prepare(RUNS_BOUND_TO_PANE_SQL).all(paneKeyMatchSuffix(paneKey)) as RunRow[]
    ).filter(
      (run) =>
        run.coordinator_pane_key !== null && isEquivalentPaneKey(run.coordinator_pane_key, paneKey)
    )
  }

  /** The newest Run `runsBoundToPane` returns, read row by row so older Runs are not loaded. */
  firstRunBoundToPane(paneKey: string): RunRow | undefined {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RUN_COLUMN_LIST projects the schema-owned Run row.
    const rows = this.db
      .prepare(RUNS_BOUND_TO_PANE_SQL)
      .iterate(paneKeyMatchSuffix(paneKey)) as Iterable<RunRow>
    for (const run of rows) {
      if (
        run.coordinator_pane_key !== null &&
        isEquivalentPaneKey(run.coordinator_pane_key, paneKey)
      ) {
        return run
      }
    }
    return undefined
  }

  /** Ids of the Runs bound to the pane whose mailbox has pointer work, newest first; Runs without mail are not read. */
  runIdsWithPointerWorkBoundToPane(paneKey: string): string[] {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the query projects these two run columns.
    const rows = this.db
      .prepare(RUNS_WITH_POINTER_WORK_BOUND_TO_PANE_SQL)
      .all(paneKeyMatchSuffix(paneKey)) as { id: string; coordinator_pane_key: string | null }[]
    return rows
      .filter(
        (run) =>
          run.coordinator_pane_key !== null &&
          isEquivalentPaneKey(run.coordinator_pane_key, paneKey)
      )
      .map((run) => run.id)
  }

  getRunRaw(id: string): RunRow | undefined {
    return this.db.prepare(RUN_BY_ID_SQL).get(id) as RunRow | undefined
  }

  getCurrentRunForCoordinator(caller: OrchestrationCoordinatorKey): RunRow | undefined {
    const run = this.runsBoundToCoordinator(caller)[0]
    return run ? exposeRunTimestamps(run) : undefined
  }

  /** The named Run when this caller still coordinates it; a coordinator keeps every Run it created. */
  getCoordinatedRun(caller: OrchestrationCoordinatorKey, runId: string): RunRow | undefined {
    const run = this.runsBoundToCoordinator(caller).find((bound) => bound.id === runId)
    return run ? exposeRunTimestamps(run) : undefined
  }

  /** Runs bound to this caller by pane or by Orca session id, newest (current) first; a caller without one matches as before. */
  runsBoundToCoordinator(caller: OrchestrationCoordinatorKey): RunRow[] {
    if (caller.orcaSessionId === null) {
      return caller.paneKey === null ? [] : this.runsBoundToPane(caller.paneKey)
    }
    const rows =
      caller.paneKey === null
        ? this.db.prepare(RUNS_BOUND_TO_SESSION_SQL).all(caller.orcaSessionId)
        : this.db
            .prepare(RUNS_BOUND_TO_COORDINATOR_SQL)
            .all(paneKeyMatchSuffix(caller.paneKey), caller.orcaSessionId)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT * over this table returns the row shape its schema and row type define, like every row cast in db/.
    return (rows as RunRow[]).filter((run) => runBoundToCoordinator(run, caller))
  }

  unbindOtherRunsForCoordinator(
    caller: OrchestrationCoordinatorKey,
    exceptRunId: string
  ): string[] {
    return this.runsBoundToCoordinator(caller).flatMap((run) =>
      run.id === exceptRunId ? [] : this.unbindRun(run)
    )
  }

  private unbindRun(run: RunRow, markClosed = false): string[] {
    const changed: string[] = []
    const address = mailboxAddressOf(runCoordinatorKey(run))
    if (
      address !== null &&
      this.orchestration.runCoordinatorMail.routeAllUnreadDirectMessagesToRunMailbox(
        run.id,
        address
      ) > 0
    ) {
      changed.push(address)
    }
    changed.push(`run:${run.id}`)
    this.db
      .prepare(
        `UPDATE runs
           SET coordinator_handle = NULL, coordinator_pane_key = NULL, coordinator_orca_session_id = NULL,
               coordinator_orca_session_id_generation = NULL,
               consumer_generation = consumer_generation + 1,
               closed_at = CASE WHEN ? AND closed_at IS NULL THEN datetime('now') ELSE closed_at END,
               updated_at = datetime('now')
           WHERE id = ?`
      )
      .run(markClosed ? 1 : 0, run.id)
    this.orchestration.mailboxDeliveries.fenceUnacknowledgedMailboxDeliveries(`run:${run.id}`)
    dropReaderlessRunQuestions(this.orchestration, run.id)
    return changed
  }

  closeRun(runId: string, caller?: OrchestrationCoordinatorKey): RunRow | undefined {
    let changed: string[] = []
    let found = false
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const run = this.getRunRaw(runId)
      if (run && run.legacy === 0) {
        found = true
        const hasBound = Boolean(
          run.coordinator_handle || run.coordinator_pane_key || run.coordinator_orca_session_id
        )
        if (caller && (!run.closed_at || hasBound) && !runBoundToCoordinator(run, caller)) {
          throw new OrchestrationError(
            'consumer_fenced',
            `This caller does not coordinate Run ${run.id}. Nothing changed.`,
            { effectsApplied: false }
          )
        }
        if (!run.closed_at || hasBound) {
          const blockers = this.db.prepare(CLOSE_BLOCKERS_SQL).all(runId)
          const workers = blockers.flatMap((r) =>
            r.kind === 'worker' && typeof r.label === 'string' ? [r.label] : []
          )
          const questions = blockers.flatMap((r) =>
            r.kind === 'question' && typeof r.label === 'string' ? [r.label] : []
          )
          if (workers.length > 0 || questions.length > 0) {
            const parts = [
              workers.length && `active workers: ${workers.join(', ')}`,
              questions.length && `open questions: ${questions.join(', ')}`
            ].filter(Boolean)
            throw new OrchestrationError(
              'run_has_active_work',
              `Run ${runId} cannot be closed yet (${parts.join('; ')}). Finish or stop them first. No effects were applied.`,
              { effectsApplied: false, runId, activeWorkers: workers, openQuestions: questions }
            )
          }
          changed = this.unbindRun(run, true)
        }
      }
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    if (!found) {
      return undefined
    }
    if (changed.length > 0) {
      this.orchestration.crewChanges.notify(
        Object.assign(new Set(['topology'] as const), { trafficAddresses: new Set(changed) })
      )
    }
    return this.getRun(runId)
  }

  requireOpenRun(runId: string): void {
    assertRunOpen(this.getRunRaw(runId))
  }

  requireRun(runId: string): void {
    if (!this.getRunRaw(runId)) {
      throw new Error(`Run not found: ${runId}`)
    }
  }
}
