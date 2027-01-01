import { OrchestrationStore } from '../orchestration-store'
import type { DispatchContextRow } from '../orchestration-records'
import { OrchestrationError } from '../../orchestration-error'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { ORCHESTRATION_CONTRACT_VERSION as CURRENT_CONTRACT_VERSION } from '#shared/orchestration/orchestration-runtime-capabilities'
import { generateId } from '../generated-id'
import { paneKeyMatchSuffix } from '../pane-key-match'
import { claimDispatchContextRow } from '../dispatch-row-writer'
import { recordedCreatorIdentity, type DispatchCreator } from '../dispatch-depth'
import { transitionLifecycleWithDb } from '../lifecycle-transition'
import {
  taskNotFoundError,
  taskNotStartableError
} from '../../coordinator/dispatch/task-dispatch-refusal'
import { dispatchAssigneeOrcaSessionId } from '../../addressing/session-lineage/dispatch-assignee-orca-session-id'
import { assertTakesNewWork } from '../worker-terminal/worker-terminal-transfer'
import {
  DISPATCH_LINK_COLUMNS,
  DISPATCH_LINK_JOINS,
  DISPATCH_LINKS_CREATED_BY_PANES_SQL,
  DISPATCH_LINKS_CREATED_BY_SESSIONS_SQL,
  REMOTE_DISPATCH_LINK_COLUMNS,
  REMOTE_DISPATCH_LINK_JOINS,
  dispatchLinkRows,
  type DispatchCreatorLink
} from './dispatch-links-by-id'
import { getRemoteDispatch } from '../remote-owned/remote-dispatch-records'
import { WORKER_DISPATCH_WORKTREE_EXPR } from '../worker-dispatch/worker-created-worktrees'
import { retireRemotePlacement } from '../remote-owned/remote-placement-hold'
import { DISPATCH_CONTEXT_COLUMN_LIST } from '../row-column-lists'
import {
  DISPATCHES_CREATED_BY_ANY_SQL,
  listDispatchesCreatedByAny,
  type CreatedDispatch
} from './dispatches-created-by-any-read'

export { DISPATCHES_CREATED_BY_ANY_SQL, listDispatchesCreatedByAny, type CreatedDispatch }

// UNION ALL avoids 4 temp B-tree sorts across all joined columns; pane branches skip rows already matched by session.
export const DISPATCH_LINKS_CREATED_BY_ANY_SQL = `
  SELECT ${DISPATCH_LINK_COLUMNS} FROM dispatch_contexts d ${DISPATCH_LINK_JOINS}
  WHERE d.creator_orca_session_id IN (SELECT value FROM json_each(?1))
  UNION ALL
  SELECT ${DISPATCH_LINK_COLUMNS} FROM dispatch_contexts d ${DISPATCH_LINK_JOINS}
  WHERE d.creator_pane_key IN (SELECT value FROM json_each(?2))
    AND (d.creator_orca_session_id IS NULL OR d.creator_orca_session_id NOT IN (SELECT value FROM json_each(?1)))
  UNION ALL
  SELECT ${REMOTE_DISPATCH_LINK_COLUMNS} FROM remote_dispatches rd ${REMOTE_DISPATCH_LINK_JOINS}
  WHERE rd.creator_orca_session_id IN (SELECT value FROM json_each(?1))
  UNION ALL
  SELECT ${REMOTE_DISPATCH_LINK_COLUMNS} FROM remote_dispatches rd ${REMOTE_DISPATCH_LINK_JOINS}
  WHERE rd.creator_pane_key IN (SELECT value FROM json_each(?2))
    AND (rd.creator_orca_session_id IS NULL OR rd.creator_orca_session_id NOT IN (SELECT value FROM json_each(?1)))`

export class DispatchStore extends OrchestrationStore {
  createDispatchContext(params: {
    taskId: string
    assigneeHandle: string
    // Pane identity survives handle reissue, preserving worker_done authority.
    assigneePaneKey?: string
    launchTokenHash?: string
    processIncarnation?: string
    /** The assignee's serialized host scope, matching its worker-terminal custody row. */
    hostScope?: string | null
    /** Who is dispatching, for nesting depth. Required so a new caller must decide. */
    creator: DispatchCreator
    maxDepth: number
  }): DispatchContextRow {
    return this.notifyCrewAfter('createDispatchContext', params, () => {
      const { taskId, assigneeHandle, assigneePaneKey, launchTokenHash, processIncarnation } =
        params
      const depth = this.orchestration.dispatchDepth.resolveChildDispatchDepth(
        params.creator,
        params.maxDepth
      )
      const task = this.orchestration.tasks.getTask(taskId)
      if (!task) {
        throw taskNotFoundError(`Task not found: ${taskId}`, { taskId })
      }
      if (task.status !== 'ready') {
        throw taskNotStartableError(
          this.orchestration,
          `Task ${taskId} is ${task.status}; only ready tasks can be dispatched`,
          task
        )
      }

      assertTakesNewWork(this.orchestration, params, taskId)

      // Accumulate failure_count across task retries.
      const prior = this.db
        .prepare(
          'SELECT MAX(failure_count) as max_failures FROM dispatch_contexts WHERE task_id = ?'
        )
        .get(taskId) as { max_failures: number | null } | undefined
      const priorFailures = prior?.max_failures ?? 0

      const paneSuffix =
        assigneePaneKey && parsePaneKey(assigneePaneKey)
          ? paneKeyMatchSuffix(assigneePaneKey)
          : null
      const id = generateId('ctx')
      const creatorDispatchId = this.orchestration.dispatchDepth.resolveCreatorDispatchId(
        params.creator
      )
      this.db.exec('SAVEPOINT create_dispatch_context')
      try {
        const inserted = claimDispatchContextRow(this.db, {
          id,
          contractVersion: CURRENT_CONTRACT_VERSION,
          launchTokenHash: launchTokenHash ?? null,
          assigneeHandle,
          assigneePaneKey: assigneePaneKey ?? null,
          assigneeOrcaSessionId: dispatchAssigneeOrcaSessionId({
            handle: assigneeHandle,
            processIncarnation
          }),
          processIncarnation: processIncarnation ?? null,
          creatorDispatchId,
          ...recordedCreatorIdentity(params.creator),
          priorFailures,
          depth,
          taskId,
          paneSuffix
        })
        if (inserted.changes !== 1) {
          const current = this.orchestration.tasks.getTask(taskId)
          const occupied = this.orchestration.dispatchLookup.findActiveDispatchForAssignee(
            assigneeHandle,
            assigneePaneKey
          )
          if (current?.status === 'ready' && occupied) {
            throw new Error(
              `Terminal ${assigneeHandle} already has an active dispatch (${occupied.id} for task ${occupied.task_id})`
            )
          }
          // Return the same typed rejection for a lost atomic claim as for a failed precheck.
          const message = `Task ${taskId} is ${current?.status ?? 'missing'}; only ready tasks can be dispatched`
          throw current
            ? taskNotStartableError(this.orchestration, message, current)
            : taskNotFoundError(message, { taskId })
        }
        transitionLifecycleWithDb(this.db, {
          entity: 'task',
          id: taskId,
          from: 'ready',
          to: 'dispatched'
        })
        // The Task runs here now; an earlier attempt on a paired server no longer speaks for it.
        retireRemotePlacement(this.orchestration, taskId)
        const row = this.db
          .prepare(`SELECT ${DISPATCH_CONTEXT_COLUMN_LIST} FROM dispatch_contexts WHERE id = ?`)
          .get(id)
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the column list names every column of the row type, and a missing one fails compilation; the row was just claimed in this savepoint.
        const dispatch = row as DispatchContextRow
        this.db.exec('RELEASE create_dispatch_context')
        this.orchestration.hasAnyDispatchContextsCache = true
        this.orchestration.workerDockSources?.rememberDispatch(dispatch)
        this.orchestration.workerDockSources?.changedDispatch(dispatch.id)
        return dispatch
      } catch (error) {
        this.db.exec('ROLLBACK TO create_dispatch_context')
        this.db.exec('RELEASE create_dispatch_context')
        throw error
      }
    })
  }

  getDispatchContext(taskId: string): DispatchContextRow | undefined {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: DISPATCH_CONTEXT_COLUMN_LIST names every column of DispatchContextRow.
    const row = this.db
      .prepare(
        `SELECT ${DISPATCH_CONTEXT_COLUMN_LIST} FROM dispatch_contexts WHERE task_id = ? ORDER BY rowid DESC LIMIT 1`
      )
      .get(taskId) as DispatchContextRow | undefined
    this.orchestration.workerDockSources?.rememberDispatch(row)
    return row
  }

  getDispatchContextById(dispatchId: string): DispatchContextRow | undefined {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the column list names every column of the row type, and a missing one fails compilation.
    const row = this.db
      .prepare(`SELECT ${DISPATCH_CONTEXT_COLUMN_LIST} FROM dispatch_contexts WHERE id = ?`)
      .get(dispatchId) as DispatchContextRow | undefined
    this.orchestration.workerDockSources?.rememberDispatch(row)
    return row
  }

  /** The record kept here of a paired server's Dispatch. */
  remoteDispatch(dispatchId: string) {
    return getRemoteDispatch(this.orchestration, dispatchId)
  }

  reservedRemoteOrigin(
    requestKey: string,
    taskId: string,
    runId: string | undefined,
    server: { environmentId: string; peerFingerprint: string; homePeerFingerprint?: string }
  ): string | undefined {
    const row = this.db
      .prepare(
        `SELECT p.origin_ref
           FROM remote_placements p
           JOIN remote_run_links l ON l.conversation_id = p.conversation_id
          WHERE p.task_id = ? AND p.request_key = ? AND l.state = 'open'
            AND l.environment_id = ? AND l.peer_fingerprint = ? AND l.home_fingerprint = ?
            AND (? IS NULL OR l.run_id = ?)`
      )
      .get(
        taskId,
        requestKey,
        server.environmentId,
        server.peerFingerprint,
        server.homePeerFingerprint ?? server.peerFingerprint,
        runId ?? null,
        runId ?? null
      )
    return typeof row?.origin_ref === 'string' ? row.origin_ref : undefined
  }

  /** The newest Dispatches a chat created, by the Orca session id it is addressed by. */
  listDispatchIdsCreatedBySession(orcaSessionId: string, limit: number): string[] {
    const rows = this.db
      .prepare(
        'SELECT id FROM dispatch_contexts WHERE creator_orca_session_id = ? ORDER BY rowid DESC LIMIT ?'
      )
      .all(orcaSessionId, limit)
    return rows.flatMap((row) =>
      typeof row === 'object' && row !== null && 'id' in row && typeof row.id === 'string'
        ? [row.id]
        : []
    )
  }

  /** Every Dispatch these chats or panes created, of any age, here or on a paired server that runs it
   *  as its own, with only the columns that place it. */
  listDispatchLinksCreatedByAny(creators: {
    orcaSessionIds: readonly string[]
    paneKeys: readonly string[]
  }): DispatchCreatorLink[] {
    const hasSessions = creators.orcaSessionIds.length > 0
    const hasPanes = creators.paneKeys.length > 0
    if (!hasSessions && !hasPanes) {
      return []
    }
    const rows = !hasPanes
      ? this.db
          .prepare(DISPATCH_LINKS_CREATED_BY_SESSIONS_SQL)
          .all(JSON.stringify(creators.orcaSessionIds))
      : !hasSessions
        ? this.db
            .prepare(DISPATCH_LINKS_CREATED_BY_PANES_SQL)
            .all(JSON.stringify(creators.paneKeys))
        : this.db
            .prepare(DISPATCH_LINKS_CREATED_BY_ANY_SQL)
            .all(JSON.stringify(creators.orcaSessionIds), JSON.stringify(creators.paneKeys))
    const seen = new Set<string>()
    const unique: DispatchCreatorLink[] = []
    for (const link of dispatchLinkRows(rows)) {
      if (!seen.has(link.id)) {
        seen.add(link.id)
        unique.push(link)
      }
    }
    return unique
  }

  commitDispatchLaunchTokenHash(dispatchId: string, launchTokenHash: string): DispatchContextRow {
    const dispatch = this.getDispatchContextById(dispatchId)
    if (!dispatch) {
      throw new OrchestrationError('dispatch_not_found', `Dispatch ${dispatchId} was not found.`)
    }
    if (dispatch.contract_version !== CURRENT_CONTRACT_VERSION) {
      throw new OrchestrationError(
        'request_mismatch',
        `Dispatch ${dispatchId} does not use the current contract.`
      )
    }
    if (dispatch.launch_token_hash && dispatch.launch_token_hash !== launchTokenHash) {
      throw new OrchestrationError(
        'request_mismatch',
        `Dispatch ${dispatchId} already has a different launch-token commitment.`
      )
    }
    this.db
      .prepare(
        `UPDATE dispatch_contexts
       SET launch_token_hash = COALESCE(launch_token_hash, ?)
       WHERE id = ?`
      )
      .run(launchTokenHash, dispatchId)
    return this.getDispatchContextById(dispatchId) as DispatchContextRow
  }

  listDispatchesCreatedByAny(
    creators: { orcaSessionIds: readonly string[]; paneKeys: readonly string[] },
    recentLimit: number
  ): CreatedDispatch[] {
    return listDispatchesCreatedByAny(this.orchestration, creators, recentLimit)
  }

  /** Whether a worker none of these chats started has work open in this workspace. */
  hasForeignWorkerIn(workspaceId: string, orcaSessionIds: readonly string[]): boolean {
    return (
      this.db
        .prepare(
          `SELECT 1 FROM dispatch_contexts dc JOIN worker_dispatches wd ON wd.dispatch_id = dc.id
            WHERE dc.status IN ('pending', 'dispatched') AND (${WORKER_DISPATCH_WORKTREE_EXPR}) = ?
              AND (dc.creator_orca_session_id IS NULL
                OR dc.creator_orca_session_id NOT IN (SELECT value FROM json_each(?)))
            LIMIT 1`
        )
        .get(workspaceId, JSON.stringify(orcaSessionIds)) !== undefined
    )
  }
}
