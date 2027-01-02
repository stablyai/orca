import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import { KeyedChangeJournal } from '#shared/collections/keyed-change-journal'
import type { AgentStatusChange } from '../contracts/agent-status-contract'
import { orchestrationContextsEqual } from '../orchestration/agent-status-orchestration-context'

function embeddedOrchestrationOf(entry: AgentStatusEntry | undefined) {
  const orchestration = entry?.orchestration
  return orchestration?.parentPaneKey ? orchestration : undefined
}

function sameEmbeddedOrchestration(
  previous: AgentStatusEntry | undefined,
  current: AgentStatusEntry | undefined
): boolean {
  const prevOrch = embeddedOrchestrationOf(previous)
  const nextOrch = embeddedOrchestrationOf(current)
  if (!prevOrch && !nextOrch) {
    return true
  }
  if (!prevOrch || !nextOrch || !previous || !current) {
    return false
  }
  return (
    previous.paneKey === current.paneKey &&
    previous.worktreeId === current.worktreeId &&
    previous.connectionId === current.connectionId &&
    (prevOrch === nextOrch || orchestrationContextsEqual(prevOrch, nextOrch))
  )
}

export function collectOrchestrationRevisionChanges(
  changes: readonly AgentStatusChange[],
  moved: ReadonlySet<string>
): { embeddedChanged: boolean; changedWorktreeKeys: Set<string> | null } {
  let embeddedChanged = false
  let changedWorktreeKeys: Set<string> | null = null
  for (const change of changes) {
    if (
      !embeddedChanged &&
      (!sameEmbeddedOrchestration(change.previous, change.current) ||
        (moved.has(change.paneKey) && embeddedOrchestrationOf(change.current) !== undefined))
    ) {
      embeddedChanged = true
    }
    if (change.previous?.worktreeId !== change.current?.worktreeId) {
      changedWorktreeKeys ??= new Set()
      changedWorktreeKeys.add(change.paneKey)
    }
  }
  return { embeddedChanged, changedWorktreeKeys }
}

/** Lazy index of status rows with embedded parent lineage, plus a worktreeId change journal. */
export class AcceptedAgentStatusOrchestrationIndex {
  private built = false
  private readonly embeddedEntries = new Map<string, AgentStatusEntry>()
  embeddedRevision = 0
  readonly worktreeJournal = new KeyedChangeJournal()

  private ensureBuilt(rows: ReadonlyMap<string, AgentStatusEntry>): void {
    if (this.built) {
      return
    }
    this.built = true
    this.embeddedEntries.clear()
    for (const [key, entry] of rows) {
      if (entry.orchestration?.parentPaneKey) {
        this.embeddedEntries.set(key, entry)
      }
    }
  }

  applyOperation(key: string, value: AgentStatusEntry | null, existedInRows: boolean): void {
    if (!this.built) {
      return
    }
    if (value === null || !value.orchestration?.parentPaneKey) {
      this.embeddedEntries.delete(key)
      return
    }
    if (!this.embeddedEntries.has(key) && existedInRows && this.embeddedEntries.size > 0) {
      // Rebuild lazily to keep rows Map order when an existing entry gains parent lineage.
      this.built = false
      this.embeddedEntries.clear()
      return
    }
    this.embeddedEntries.set(key, value)
  }

  embedded(rows: ReadonlyMap<string, AgentStatusEntry>): Iterable<AgentStatusEntry> {
    this.ensureBuilt(rows)
    return this.embeddedEntries.values()
  }
}
