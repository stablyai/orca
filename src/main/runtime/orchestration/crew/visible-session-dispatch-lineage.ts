import { chatPaneKeySessionId } from '#shared/agent-session/view/chat-pane-address'
import type { AgentStatusOrchestrationContext } from '#shared/agent-status/contracts/agent-status-types'
import type { SettledAssignment } from '../db/dispatch-context/dispatch-lookup'
import type { AgentSessionRecordReader } from '../addressing/session-lineage/structured-session-lineage'
import type { OrchestrationProjectionFacts } from './orchestration-projection-facts'

type Contexts = Record<string, AgentStatusOrchestrationContext>
type ParentPaneOf = (row: SettledAssignment, pane: string) => string | undefined
type Snapshot = {
  inputs: readonly unknown[]
  /** Workers created by or under a terminal, which can rebind without a dispatch or conversation write. */
  terminals: ReadonlyMap<string, SettledAssignment>
  terminalRevisions: readonly unknown[]
  presented: Contexts
}

const snapshots = new WeakMap<OrchestrationProjectionFacts, Snapshot>()

const sameInputs = (left: readonly unknown[], right: readonly unknown[]): boolean =>
  left.length === right.length && left.every((value, index) => value === right[index])

export function restoredSessionContexts(
  facts: OrchestrationProjectionFacts,
  terminalRevisions: readonly unknown[],
  records: AgentSessionRecordReader | null,
  resolve: (id: string) => string,
  parentPaneOf: ParentPaneOf
): Contexts | undefined {
  if (!records?.listVisibleSessionIds || !records.listClearedFrom) {
    return undefined
  }
  // Presented assignments win anyway; following their sessions would reread history on each heartbeat.
  const presented = new Set<string | null>(
    [...facts.rows()].map((row) => row.assignee_orca_session_id)
  )
  const revisions = [records.senderIdentityRevision?.(), records.lineageRevision?.()]
  const inputs = [facts.historyChanges, ...revisions, ...[...presented].sort()]
  let snapshot = snapshots.get(facts)
  if (!snapshot || revisions.includes(undefined) || !sameInputs(snapshot.inputs, inputs)) {
    const ids = visibleLineage(records.listVisibleSessionIds(), records.listClearedFrom)
    snapshot = facts.rereadHistory(() =>
      readHistory(
        facts,
        inputs,
        terminalRevisions,
        ids.filter((id) => !presented.has(id)),
        resolve,
        parentPaneOf
      )
    )
    snapshots.set(facts, snapshot)
  } else if (
    snapshot.terminals.size > 0 &&
    (terminalRevisions[0] === undefined ||
      !sameInputs(snapshot.terminalRevisions, terminalRevisions))
  ) {
    snapshot.presented = withTerminalParents(snapshot, parentPaneOf)
    snapshot.terminalRevisions = terminalRevisions
  }
  return Object.keys(snapshot.presented).length ? snapshot.presented : undefined
}

/** The open chats, and the chats a /clear continued into each. */
function visibleLineage(
  visible: readonly string[],
  clearedFrom: (sessionId: string) => readonly string[]
): string[] {
  const ids = new Set(visible)
  for (const id of ids) {
    for (const predecessor of clearedFrom(id)) {
      ids.add(predecessor)
    }
  }
  return [...ids]
}

const factKey = (id: string): string => `restored-session:${id}`

function readHistory(
  facts: OrchestrationProjectionFacts,
  inputs: readonly unknown[],
  terminalRevisions: readonly unknown[],
  ids: readonly string[],
  resolve: (id: string) => string,
  parentPaneOf: ParentPaneOf
): Snapshot {
  const missing = ids.filter((id) => !facts.has(factKey(id)))
  const read = new Map<string | null, SettledAssignment>(
    missing.length === 0
      ? []
      : facts.view.dispatchLookup
          .latestSettledAssignments(missing)
          .map((row) => [row.assignee_orca_session_id, row])
  )
  const latest = new Map<string, SettledAssignment>()
  for (const id of ids) {
    // The session key also hears of the chat's next assignment.
    const row = facts.memo(factKey(id), [`session:${id}`], () => read.get(id), rowDependencies)
    if (!row) {
      continue
    }
    const pane = resolve(id)
    if ((latest.get(pane)?.presentation_order ?? -Infinity) < row.presentation_order) {
      latest.set(pane, row)
    }
  }
  const presented: Contexts = {}
  const terminals = new Map<string, SettledAssignment>()
  for (const [pane, row] of latest) {
    const parent = parentPaneOf(row, pane)
    const terminalCreated = row.created_by_pane_key && !row.creator_orca_session_id
    if (!parent || terminalCreated || !chatPaneKeySessionId(parent)) {
      terminals.set(pane, row)
    }
    nest(presented, pane, row, parent)
  }
  return { inputs, terminals, terminalRevisions, presented }
}

function rowDependencies(row: SettledAssignment | undefined): string[] {
  return row
    ? [
        `task:${row.task_id}`,
        `run:${row.run_id}`,
        ...(row.created_by_terminal_handle ? [`handle:${row.created_by_terminal_handle}`] : [])
      ]
    : []
}

function withTerminalParents(
  { presented, terminals }: Snapshot,
  parentPaneOf: ParentPaneOf
): Contexts {
  const contexts = { ...presented }
  for (const [pane, row] of terminals) {
    nest(contexts, pane, row, parentPaneOf(row, pane))
  }
  return contexts
}

function nest(
  contexts: Contexts,
  pane: string,
  {
    task_id: taskId,
    id: dispatchId,
    status: dispatchStatus,
    task_title: taskTitle,
    display_name: displayName,
    kind
  }: SettledAssignment,
  restoredParentPaneKey: string | undefined
): void {
  if (restoredParentPaneKey && restoredParentPaneKey !== pane) {
    const title = taskTitle || displayName || undefined
    contexts[pane] = {
      taskId,
      dispatchId,
      dispatchStatus,
      restoredParentPaneKey,
      ...(title ? { taskTitle: title } : {}),
      ...(kind ? { kind } : {})
    }
  } else {
    delete contexts[pane]
  }
}
