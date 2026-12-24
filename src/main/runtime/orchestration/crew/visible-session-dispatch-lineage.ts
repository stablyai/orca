import { chatPaneKeySessionId } from '../../../../shared/agent-session/view/chat-pane-address'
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
  terminals: Map<string, DispatchContextRow>
}

// The projection view belongs to one connection and its memoized presentation index.
const snapshots = new WeakMap<OrchestrationDb, Snapshot>()

export function restoredSessionContexts(
  db: OrchestrationDb,
  generation: number,
  records: AgentSessionRecordReader | null,
  resolve: (id: string) => string,
  project: (row: DispatchContextRow, pane: string) => AgentStatusOrchestrationContext,
  onRebuild?: () => void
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
    return withTerminalParents(previous.contexts, previous.terminals, project)
  }

  onRebuild?.()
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
  const terminals = new Map<string, DispatchContextRow>()
  for (const [pane, row] of latest) {
    const display = project(row, pane)
    if (!display.parentPaneKey || !chatPaneKeySessionId(display.parentPaneKey)) {
      terminals.set(pane, row)
      continue
    }
    if (display.parentPaneKey === pane) {
      continue
    }
    contexts ??= {}
    contexts[pane] = nestingOnly(display, row, display.parentPaneKey)
  }
  if (visibility !== undefined && lineage) {
    snapshots.set(db, { generation, visibility, lineage, contexts, terminals })
  }
  return withTerminalParents(contexts, terminals, project)
}

// A terminal may rebind independently of the dispatch or conversation store revisions.
function withTerminalParents(
  contexts: Contexts | undefined,
  terminals: ReadonlyMap<string, DispatchContextRow>,
  project: (row: DispatchContextRow, pane: string) => AgentStatusOrchestrationContext
): Contexts | undefined {
  if (!terminals.size) {
    return contexts
  }
  const result = { ...contexts }
  for (const [pane, row] of terminals) {
    const display = project(row, pane)
    if (display.parentPaneKey && display.parentPaneKey !== pane) {
      result[pane] = nestingOnly(display, row, display.parentPaneKey)
    }
  }
  return Object.keys(result).length ? result : undefined
}

function nestingOnly(
  display: AgentStatusOrchestrationContext,
  row: DispatchContextRow,
  parent: string
): AgentStatusOrchestrationContext {
  return {
    taskId: display.taskId,
    dispatchId: display.dispatchId,
    dispatchStatus: row.status,
    restoredParentPaneKey: parent,
    ...(display.taskTitle ? { taskTitle: display.taskTitle } : {}),
    ...(display.displayName ? { displayName: display.displayName } : {})
  }
}
