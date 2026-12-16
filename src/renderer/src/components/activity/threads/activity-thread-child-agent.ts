import type {
  AgentStatusEntry,
  AgentStatusOrchestrationContext,
  AgentStatusState
} from '../../../../../shared/agent-status/contracts/agent-status-types'
import {
  buildAgentRowLineageTree,
  resolveAgentRowParentPaneKey,
  type AgentLineageSourceRow
} from '../../dashboard/rows/agent-row-lineage-model'
import { isRunningActivityState } from '../events/activity-event-state'
import type { ActivityLiveAgentState } from './activity-thread-types'

type ChildAgentLineageEntry = Pick<AgentStatusEntry, 'terminalHandle' | 'orchestration'> & {
  state?: AgentStatusState
}

/** Full threads or synthetic structural rows; every field past `paneKey` is optional. */
export type ChildAgentClassifiableThread = {
  paneKey: string
  /** Running while the pane's own turn is live (working, monitoring or waiting on the user); unverifiable is not. */
  currentAgentState?: ActivityLiveAgentState | null
  currentAgentEntry?: ChildAgentLineageEntry | null
  /** The pane's own status row; its state decides whether the pane has finished. */
  paneEntry?: ChildAgentLineageEntry | null
  latestEvent?: { entry: ChildAgentLineageEntry; state?: AgentStatusState } | null
  events?: readonly { entry: ChildAgentLineageEntry }[]
}

/** A nonblank identifier, verbatim; a blank one names nothing. */
export function nonBlankId(value: string | null | undefined): string | undefined {
  return value != null && value.trim().length > 0 ? value : undefined
}

/** Whether a row names a parent other than itself; any self evidence means no, and `coordinatorHandle` is no parent. */
export function namesOtherParent(
  orchestration: AgentStatusOrchestrationContext | undefined,
  paneKey: string,
  ownHandle: string | undefined
): boolean {
  const parentPane = nonBlankId(orchestration?.parentPaneKey)
  const parentHandle = nonBlankId(orchestration?.parentTerminalHandle)
  if (parentPane === paneKey || (ownHandle !== undefined && parentHandle === ownHandle)) {
    return false
  }
  return parentPane !== undefined || parentHandle !== undefined
}

/** Whether the named parent pane or handle belongs to a listed row other than `selfPaneKey`. */
export type ParentPresence = (
  parentPane: string | undefined,
  parentHandle: string | undefined,
  selfPaneKey: string
) => boolean

const NO_PARENT_PRESENT: ParentPresence = () => false

/** A finished worker whose named coordinator is gone: its coordinator, not you, got its result. */
export function isOrphanedFinishedWorker(
  thread: ChildAgentClassifiableThread,
  ownHandle: string | undefined,
  parentPresent: ParentPresence = NO_PARENT_PRESENT
): boolean {
  if (thread.currentAgentState != null) {
    return false
  }
  const pane = thread.paneEntry
  // The pane's own row decides: a stale working row over an older done event has not finished.
  if ((pane ? pane.state : thread.latestEvent?.state) !== 'done') {
    return false
  }
  // Newest entry only, so a reused pane whose newest entry has no lineage stays listed.
  const orchestration = (thread.currentAgentEntry ?? pane ?? thread.latestEvent?.entry)
    ?.orchestration
  return (
    namesOtherParent(orchestration, thread.paneKey, nonBlankId(ownHandle)) &&
    !parentPresent(
      nonBlankId(orchestration?.parentPaneKey),
      nonBlankId(orchestration?.parentTerminalHandle),
      thread.paneKey
    )
  )
}

/** Every entry that can carry the pane's orchestration lineage, newest first. */
function candidateEntries(thread: ChildAgentClassifiableThread): ChildAgentLineageEntry[] {
  const entries: ChildAgentLineageEntry[] = []
  if (thread.currentAgentEntry) {
    entries.push(thread.currentAgentEntry)
  }
  if (thread.latestEvent?.entry) {
    entries.push(thread.latestEvent.entry)
  }
  for (const event of thread.events ?? []) {
    entries.push(event.entry)
  }
  return entries
}

function firstReportedTerminalHandle(thread: ChildAgentClassifiableThread): string | undefined {
  for (const entry of candidateEntries(thread)) {
    if (entry.terminalHandle) {
      return entry.terminalHandle
    }
  }
  return undefined
}

/** What one thread feeds parent classification; threads with equal inputs resolve the same parent. A parentless worker's fold also reads its newest state, which callers read per pane. */
export function childAgentLineageInputs(thread: ChildAgentClassifiableThread): {
  terminalHandle: string | undefined
  /** Serialized lineage of every entry that carries one; null when none does. */
  orchestration: string | null
} {
  // Probes stop at the first lineage that resolves, so a repeat of an earlier one never decides.
  const orchestrations = new Set<string>()
  for (const entry of candidateEntries(thread)) {
    if (entry.orchestration) {
      orchestrations.add(JSON.stringify(entry.orchestration))
    }
  }
  return {
    terminalHandle: firstReportedTerminalHandle(thread),
    orchestration: orchestrations.size > 0 ? [...orchestrations].join('\n') : null
  }
}

/** Reuse dashboard lineage classification: the newest still-resolving parent wins across history. A finished worker whose named coordinator is gone stays folded (its coordinator, not you, got its result); other orphans and cycles stay top-level. A live child is never hidden, whatever its ancestors are doing: a row's visibility depends only on that chat's own state. */
export function collectHiddenChildAgentPaneKeys(
  threads: readonly ChildAgentClassifiableThread[]
): Set<string> {
  return classifyChildAgents(threads).hidden
}

/** Each child's parent and the children a hidden-children view folds away. */
export function classifyChildAgents(threads: readonly ChildAgentClassifiableThread[]): {
  parentPaneKeyByChild: Map<string, string>
  hidden: Set<string>
} {
  const baseRows: AgentLineageSourceRow[] = threads.map((thread) => ({
    paneKey: thread.paneKey,
    entry: { terminalHandle: firstReportedTerminalHandle(thread) }
  }))
  const rowsByPaneKey = new Map<string, AgentLineageSourceRow>()
  for (const row of baseRows) {
    if (!rowsByPaneKey.has(row.paneKey)) {
      rowsByPaneKey.set(row.paneKey, row)
    }
  }
  const paneKeyByTerminalHandle = new Map<string, string>()
  for (const row of baseRows) {
    if (row.entry.terminalHandle && !paneKeyByTerminalHandle.has(row.entry.terminalHandle)) {
      paneKeyByTerminalHandle.set(row.entry.terminalHandle, row.paneKey)
    }
  }

  const hidden = new Set<string>()
  const rows = threads.map((thread, index) => {
    const base = baseRows[index]
    for (const entry of candidateEntries(thread)) {
      if (!entry.orchestration) {
        continue
      }
      const probe: AgentLineageSourceRow = {
        paneKey: thread.paneKey,
        entry: { terminalHandle: base.entry.terminalHandle, orchestration: entry.orchestration }
      }
      if (resolveAgentRowParentPaneKey(probe, rowsByPaneKey, paneKeyByTerminalHandle)) {
        return probe
      }
    }
    // No lineage resolves, so a parent this thread names is gone.
    if (isOrphanedFinishedWorker(thread, base.entry.terminalHandle)) {
      hidden.add(thread.paneKey)
    }
    return base
  })

  const livePaneKeys = new Set(
    threads
      .filter((thread) => isRunningActivityState(thread.currentAgentState))
      .map((thread) => thread.paneKey)
  )
  const tree = buildAgentRowLineageTree(rows)
  const parentPaneKeyByChild = new Map<string, string>()
  for (const [parentPaneKey, children] of tree.childrenByParentPaneKey) {
    for (const child of children) {
      parentPaneKeyByChild.set(child.paneKey, parentPaneKey)
    }
  }
  for (const paneKey of tree.childPaneKeys) {
    if (!livePaneKeys.has(paneKey)) {
      hidden.add(paneKey)
    }
  }
  return { parentPaneKeyByChild, hidden }
}
