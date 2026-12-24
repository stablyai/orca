import type { AgentStatusOrchestrationContext } from '../../../../shared/agent-status/contracts/agent-status-types'
import type { OrchestrationDb } from '../db/orchestration-db'
import type { DispatchContextRow } from '../db/orchestration-records'
import type { AgentSessionRecordReader } from '../addressing/session-lineage/structured-session-lineage'
import { latestSettledAssignments } from '../db/dispatch-context/visible-session-lineage'

type Contexts = Record<string, AgentStatusOrchestrationContext>
type Snapshot = {
  generation: number
  visibility: number
  lineage: object
  contexts: Contexts | undefined
}

// The projection view belongs to one connection and its memoized presentation index.
const snapshots = new WeakMap<OrchestrationDb, Snapshot>()

export function restoredSessionContexts(
  db: OrchestrationDb,
  generation: number,
  records: AgentSessionRecordReader | null,
  resolve: (id: string) => string,
  project: (row: DispatchContextRow, pane: string) => AgentStatusOrchestrationContext
): Contexts | undefined {
  if (!records?.listVisibleSessionIds || !records.listClearedFrom) {
    return undefined
  }
  const visibility = records.senderIdentityRevision?.()
  const lineage = records.lineageRevision?.()
  const previous = snapshots.get(db)
  if (
    previous &&
    previous.generation === generation &&
    previous.visibility === visibility &&
    previous.lineage === lineage
  ) {
    return previous.contexts
  }

  const ids = new Set(records.listVisibleSessionIds().filter((id) => records.getRecord(id)))
  for (const id of ids) {
    for (const predecessor of records.listClearedFrom(id)) {
      ids.add(predecessor)
    }
  }
  const latest = new Map<string, DispatchContextRow & { presentation_order: number }>()
  for (const row of latestSettledAssignments(db, [...ids])) {
    if (!row.assignee_orca_session_id) {
      continue
    }
    const pane = resolve(row.assignee_orca_session_id)
    if ((latest.get(pane)?.presentation_order ?? -Infinity) < row.presentation_order) {
      latest.set(pane, row)
    }
  }
  let contexts: Contexts | undefined
  for (const [pane, row] of latest) {
    const display = project(row, pane)
    if (!display.parentPaneKey || display.parentPaneKey === pane) {
      continue
    }
    contexts ??= {}
    contexts[pane] = {
      taskId: display.taskId,
      dispatchId: display.dispatchId,
      dispatchStatus: row.status,
      restoredParentPaneKey: display.parentPaneKey,
      ...(display.taskTitle ? { taskTitle: display.taskTitle } : {}),
      ...(display.displayName ? { displayName: display.displayName } : {})
    }
  }
  if (visibility !== undefined && lineage) {
    snapshots.set(db, { generation, visibility, lineage, contexts })
  }
  return contexts
}
