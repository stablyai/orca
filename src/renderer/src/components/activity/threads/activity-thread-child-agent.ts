import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import {
  buildAgentRowLineageTree,
  resolveAgentRowParentPaneKey,
  type AgentLineageSourceRow
} from '@/lib/agent-status/presentation/agent-row-lineage-model'
import { isRunningActivityState } from '../events/activity-event-state'
import type { ActivityLiveAgentState } from './activity-thread-types'

type ChildAgentLineageEntry = Pick<AgentStatusEntry, 'terminalHandle' | 'orchestration'>

/** Accept full threads or synthetic structural rows without casts; classifier tests pin compatibility. */
export type ChildAgentClassifiableThread = {
  paneKey: string
  /** Running while the pane's own turn is live (working, monitoring or waiting on the user); unverifiable is not. */
  currentAgentState?: ActivityLiveAgentState | null
  currentAgentEntry?: ChildAgentLineageEntry | null
  latestEvent?: { entry: ChildAgentLineageEntry } | null
  events?: readonly { entry: ChildAgentLineageEntry }[]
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

/** What one thread feeds child classification; threads with equal inputs classify the same. */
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

/** Reuse dashboard lineage classification: the newest still-resolving parent wins across history. Orphans and cycles remain top-level rather than disappearing behind child filters. A live child is never hidden, whatever its ancestors are doing: a row's visibility depends only on that chat's own state. */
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
  const hidden = new Set<string>()
  for (const paneKey of tree.childPaneKeys) {
    if (!livePaneKeys.has(paneKey)) {
      hidden.add(paneKey)
    }
  }
  return { parentPaneKeyByChild, hidden }
}
