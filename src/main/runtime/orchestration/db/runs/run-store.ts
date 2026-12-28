import { OrchestrationStore } from '../orchestration-store'
import { dropReaderlessRunQuestions } from '../questions/readerless-run-questions'
import type { RunRow } from '../orchestration-records'
import {
  mailboxAddressOf,
  runBoundToCoordinator,
  runCoordinatorKey,
  type OrchestrationCoordinatorKey
} from '../../addressing/orchestration-caller-identity'
import { ORCHESTRATION_RUN_PAGE_LIMIT } from '../../../../../shared/orchestration/orchestration-run-pagination'
import {
  isEquivalentPaneKey,
  RUN_PANE_KEY_MATCH_SUFFIX_SQL,
  paneKeyMatchSuffix
} from '../pane-key-match'
import { generateId } from '../generated-id'
import type { OrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address'
import { exposeRunTimestamps } from '../utc-timestamp'
import { encodeRunListCursor, decodeRunListCursor } from '../run-list-cursor'
import type { RunListPage } from '../run-list-page'
import { RUN_COLUMN_LIST } from '../row-column-lists'
import { parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { workerSeatGrabSql } from './run-coordinator-mail-routing'
import {
  joinSharedRun,
  leaveSharedRun,
  routeSharedMemberDirectMail,
  sharedRunBindings
} from './shared-run-coordinators'

export type LegacyAdoptedMailboxOwner = {
  runId: string
  terminalHandle: string
}

// Hoist explicit projections so per-publish queries hit the statement cache.
const RUN_BY_ID_SQL = `SELECT ${RUN_COLUMN_LIST} FROM runs WHERE id = ?`
const RUNS_BOUND_TO_PANE_SQL = `SELECT ${RUN_COLUMN_LIST} FROM runs
         WHERE coordinator_pane_key IS NOT NULL AND legacy = 0 AND shared = 0
           AND ${RUN_PANE_KEY_MATCH_SUFFIX_SQL} = ?
         ORDER BY rowid DESC`
// Predicates match the partial indexes idx_runs_current_pane_exact/_leaf (created on every open).
const CURRENT_RUN_FOR_EXACT_PANE_SQL = `SELECT ${RUN_COLUMN_LIST} FROM runs
         WHERE legacy = 0 AND shared = 0 AND coordinator_pane_key IS NOT NULL AND coordinator_pane_key = ?
         ORDER BY rowid DESC LIMIT 1`
const CURRENT_RUN_FOR_PANE_LEAF_SQL = `SELECT ${RUN_COLUMN_LIST} FROM runs
         WHERE legacy = 0 AND shared = 0 AND coordinator_pane_key IS NOT NULL
           AND instr(coordinator_pane_key, ':') > 1
           AND ${RUN_PANE_KEY_MATCH_SUFFIX_SQL} = ?
         ORDER BY rowid DESC LIMIT 1`
// Empty-table statistics can outlive thousands of Runs. A coordinator session is selective.
const RUNS_BOUND_TO_SESSION_SQL = `SELECT ${RUN_COLUMN_LIST} FROM runs
         WHERE legacy = 0 AND (unlikely(coordinator_orca_session_id = +?)
           OR id IN (SELECT run_id FROM shared_run_coordinators WHERE orca_session_id = ?))
         ORDER BY rowid DESC`
// Use one query to preserve newest-first rowid order across pane and session matches; filter identity in JavaScript.
const RUNS_BOUND_TO_COORDINATOR_SQL = `SELECT ${RUN_COLUMN_LIST} FROM runs
         WHERE legacy = 0 AND (
           (coordinator_pane_key IS NOT NULL AND ${RUN_PANE_KEY_MATCH_SUFFIX_SQL} = +?)
           OR coordinator_orca_session_id = +?
           OR id IN (SELECT run_id FROM shared_run_coordinators
             WHERE pane_suffix = ? OR orca_session_id = ?)
         )
         ORDER BY rowid DESC`

type RunCoordinatorParams = {
  objective: string
  coordinatorHandle: string | null
  coordinatorPaneKey: string | null
  /** The coordinator's bare Orca session id when it is a structured session; see orca-session-address. */
  coordinatorOrcaSessionId?: OrcaSessionId | null
  shared?: boolean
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
         coordinator_orca_session_id_generation, consumer_generation, legacy, shared
       ) VALUES (?, ?, ?, ?, ?, 1, 1, 0, ?)`
      )
      .run(
        id,
        params.objective,
        coordinator.terminalHandle,
        coordinator.paneKey,
        coordinator.orcaSessionId,
        params.shared ? 1 : 0
      )
    const address = mailboxAddressOf(coordinator)
    if (address !== null) {
      this.orchestration.runCoordinatorMail.rememberRunCoordinatorHandle(id, address)
    }
    if (params.shared) {
      joinSharedRun(this.orchestration, id, coordinator)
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
    const caller = { paneKey, terminalHandle: null, orcaSessionId: null }
    const shared = this.sharedRunIds(caller)
    if (shared.size > 0) {
      const suffix = paneKeyMatchSuffix(paneKey)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RUN_COLUMN_LIST projects exactly the Run row, read lazily.
      const rows = this.db
        .prepare(RUNS_BOUND_TO_COORDINATOR_SQL)
        .iterate(suffix, null, suffix, null) as Iterable<RunRow>
      for (const run of rows) {
        if (run.shared ? shared.has(run.id) : runBoundToCoordinator(run, caller)) {
          return exposeRunTimestamps(run)
        }
      }
      return undefined
    }
    const leaf = parsePaneKey(paneKey)?.leafId
    const sql = leaf ? CURRENT_RUN_FOR_PANE_LEAF_SQL : CURRENT_RUN_FOR_EXACT_PANE_SQL
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RUN_COLUMN_LIST projects the schema-owned Run row; the adapter exposes unknown.
    const run = this.db.prepare(sql).get(leaf ?? paneKey) as RunRow | undefined
    return run ? exposeRunTimestamps(run) : undefined
  }

  // The indexed suffix narrows candidates; pane equivalence still checks remints and exact legacy keys.
  runsBoundToPane(paneKey: string): RunRow[] {
    return this.runsBoundToCoordinator({ paneKey, terminalHandle: null, orcaSessionId: null })
  }

  /** The newest Run `runsBoundToPane` returns, read row by row so older Runs are not loaded. */
  firstRunBoundToPane(paneKey: string): RunRow | undefined {
    if (this.sharedRunIds({ paneKey, terminalHandle: null, orcaSessionId: null }).size > 0) {
      return this.getCurrentRunForPane(paneKey)
    }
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

  getRunRaw(id: string): RunRow | undefined {
    return this.db.prepare(RUN_BY_ID_SQL).get(id) as RunRow | undefined
  }

  getCurrentRunForCoordinator(caller: OrchestrationCoordinatorKey): RunRow | undefined {
    const run = this.runsBoundToCoordinator(caller)[0]
    return run ? exposeRunTimestamps(run) : undefined
  }

  /** The named Run when this caller still coordinates it; a coordinator keeps every Run it created. */
  getCoordinatedRun(caller: OrchestrationCoordinatorKey, runId: string): RunRow | undefined {
    const run = this.getRunRaw(runId)
    if (!run || run.legacy !== 0) {
      return undefined
    }
    const bound = run.shared
      ? this.sharedRunIds(caller).has(runId)
      : runBoundToCoordinator(run, caller)
    return bound ? exposeRunTimestamps(run) : undefined
  }

  private sharedRunIds(caller: OrchestrationCoordinatorKey): Set<string> {
    return new Set(sharedRunBindings(this.orchestration, caller).map((binding) => binding.run_id))
  }

  /** Runs bound to this caller by pane or by Orca session id, newest (current) first; a caller without one matches as before. */
  runsBoundToCoordinator(caller: OrchestrationCoordinatorKey): RunRow[] {
    if (caller.orcaSessionId === null && caller.paneKey === null) {
      return []
    }
    const suffix = caller.paneKey === null ? null : paneKeyMatchSuffix(caller.paneKey)
    const session = caller.orcaSessionId
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT * over this table returns the row shape its schema and row type define, like every row cast in db/.
    const rows = (
      suffix === null
        ? this.db.prepare(RUNS_BOUND_TO_SESSION_SQL).all(session, session)
        : this.db.prepare(RUNS_BOUND_TO_COORDINATOR_SQL).all(suffix, session, suffix, session)
    ) as RunRow[]
    const shared = rows.some((run) => run.shared) ? this.sharedRunIds(caller) : new Set<string>()
    return rows.filter((run) =>
      run.shared ? shared.has(run.id) : runBoundToCoordinator(run, caller)
    )
  }

  unbindOtherRunsForCoordinator(
    caller: OrchestrationCoordinatorKey,
    exceptRunId: string
  ): string[] {
    const changed: string[] = []
    for (const run of this.runsBoundToCoordinator(caller)) {
      if (run.id !== exceptRunId) {
        if (run.shared) {
          changed.push(
            `run:${run.id}`,
            ...routeSharedMemberDirectMail(this.orchestration, run.id, caller)
          )
          leaveSharedRun(this.orchestration, run.id, caller)
          dropReaderlessRunQuestions(this.orchestration, run.id)
          continue
        }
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
               updated_at = datetime('now')
           WHERE id = ?`
          )
          .run(run.id)
        this.orchestration.mailboxDeliveries.fenceUnacknowledgedMailboxDeliveries(`run:${run.id}`)
        dropReaderlessRunQuestions(this.orchestration, run.id)
      }
    }
    return changed
  }

  requireRun(runId: string): void {
    if (!this.getRunRaw(runId)) {
      throw new Error(`Run not found: ${runId}`)
    }
  }
}
