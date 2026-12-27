import { chatPaneKeySessionId } from '#shared/agent-session/view/chat-pane-address'
import type { AgentStatusOrchestrationContext } from '#shared/agent-status/contracts/agent-status-types'
import type { DispatchContextRow } from '../db/orchestration-records'
import type { AgentSessionRecordReader } from '../addressing/session-lineage/structured-session-lineage'
import { latestSettledAssignments } from '../db/dispatch-context/visible-session-lineage'
import type { OrchestrationProjectionFacts } from './orchestration-projection-facts'

type Contexts = Record<string, AgentStatusOrchestrationContext>
type Project = (row: DispatchContextRow, pane: string) => AgentStatusOrchestrationContext
type Snapshot = {
  inputs: readonly unknown[]
  contexts: Contexts | undefined
  /** Workers under a terminal, which can rebind without a dispatch or conversation write. */
  terminals: ReadonlyMap<string, DispatchContextRow>
  terminalRevisions: readonly unknown[]
  presented: Contexts | undefined
}

const snapshots = new WeakMap<OrchestrationProjectionFacts, Snapshot>()

const sameInputs = (left: readonly unknown[], right: readonly unknown[]): boolean =>
  left.length === right.length && left.every((value, index) => value === right[index])

export function restoredSessionContexts(
  facts: OrchestrationProjectionFacts,
  terminalRevisions: readonly unknown[],
  records: AgentSessionRecordReader | null,
  resolve: (id: string) => string,
  project: Project
): Contexts | undefined {
  if (!records?.listVisibleSessionIds || !records.listClearedFrom) {
    return undefined
  }
  // Presented assignments win anyway; following their sessions would reread history on each heartbeat.
  const presented = new Set<string | null>(
    [...facts.rows()].map((row) => row.assignee_orca_session_id)
  )
  const revisions = [records.senderIdentityRevision?.(), records.lineageRevision?.()]
  const inputs = [facts.historyChanges, ...revisions, ...presented]
  let snapshot = snapshots.get(facts)
  if (!snapshot || revisions.includes(undefined) || !sameInputs(snapshot.inputs, inputs)) {
    const ids = visibleLineage(records.listVisibleSessionIds(), records, records.listClearedFrom)
    snapshot = readHistory(
      facts,
      inputs,
      ids.filter((id) => !presented.has(id)),
      resolve,
      project
    )
    snapshots.set(facts, snapshot)
  }
  if (
    snapshot.terminals.size > 0 &&
    (terminalRevisions[0] === undefined ||
      !sameInputs(snapshot.terminalRevisions, terminalRevisions))
  ) {
    snapshot.presented = withTerminalParents(snapshot, project)
    snapshot.terminalRevisions = terminalRevisions
  }
  return snapshot.presented
}

/** The open chats, and the chats a /clear continued into each. */
function visibleLineage(
  visible: readonly string[],
  records: Pick<AgentSessionRecordReader, 'getRecord'>,
  clearedFrom: (sessionId: string) => readonly string[]
): string[] {
  const ids = new Set(visible.filter((id) => records.getRecord(id)))
  for (const id of ids) {
    for (const predecessor of clearedFrom(id)) {
      ids.add(predecessor)
    }
  }
  return [...ids]
}

function readHistory(
  facts: OrchestrationProjectionFacts,
  inputs: readonly unknown[],
  ids: readonly string[],
  resolve: (id: string) => string,
  project: Project
): Snapshot {
  const rows = latestSettledAssignments(facts.view, ids)
  // Hears of each chat's next assignment; kept facts make rereading after a tab change cheap.
  for (const id of ids) {
    facts.memo(`restored-session:${id}`, [`session:${id}`], () => id)
  }
  const latest = new Map<string, (typeof rows)[number]>()
  for (const row of rows) {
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
    } else if (display.parentPaneKey !== pane) {
      contexts ??= {}
      contexts[pane] = nestingOnly(display, display.parentPaneKey)
    }
  }
  return { inputs, contexts, terminals, terminalRevisions: [], presented: contexts }
}

function withTerminalParents(
  { contexts, terminals }: Snapshot,
  project: Project
): Contexts | undefined {
  const result = { ...contexts }
  for (const [pane, row] of terminals) {
    const display = project(row, pane)
    if (display.parentPaneKey && display.parentPaneKey !== pane) {
      result[pane] = nestingOnly(display, display.parentPaneKey)
    }
  }
  return Object.keys(result).length ? result : undefined
}

function nestingOnly(
  { taskId, dispatchId, dispatchStatus, taskTitle, displayName }: AgentStatusOrchestrationContext,
  restoredParentPaneKey: string
): AgentStatusOrchestrationContext {
  return {
    taskId,
    dispatchId,
    dispatchStatus,
    restoredParentPaneKey,
    ...(taskTitle ? { taskTitle } : {}),
    ...(displayName ? { displayName } : {})
  }
}
