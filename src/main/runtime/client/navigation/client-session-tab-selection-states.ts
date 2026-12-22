import type { RuntimeMobileSessionTabsResult } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { PersistedMobileClientTabSelections } from '../../../../shared/orca-profiles/persisted-state-types'
import { worktreeIdsEqual } from '../../../../shared/worktree/id'
import { revokeChatCloseFences } from '../../agent-session/agent-session-publication-fence'
import type { StoredClientSessionTabSelection } from './client-session-tab-closed-selection'
import { serializeClientSessionTabSelections } from './client-session-tab-selection-persistence'
import { topLevelTabId } from './client-session-tab-selection-projection'

type PersistListener = (
  state: PersistedMobileClientTabSelections,
  opts: { durable: boolean }
) => void

/** Each client's stored selections: their writes, persistence and the reads a chat close guards on. */
export class ClientSessionTabSelectionStates {
  protected statesByClient = new Map<string, Map<string, StoredClientSessionTabSelection>>()
  private persistListener: PersistListener | null = null
  private writes = 0

  setPersistListener(listener: PersistListener): void {
    this.persistListener = listener
  }

  serialize(): PersistedMobileClientTabSelections {
    return serializeClientSessionTabSelections(this.statesByClient)
  }

  /** `undo` unrecords an exposure whose durable write failed, so a retry writes it again instead of trusting memory. */
  protected persistNow(durable = false, undo?: () => void): void {
    try {
      this.persistListener?.(this.serialize(), { durable })
    } catch (error) {
      undo?.()
      throw error
    }
  }

  protected getStatesByWorktree(
    clientNavigationId: string
  ): Map<string, StoredClientSessionTabSelection> {
    let statesByWorktree = this.statesByClient.get(clientNavigationId)
    if (!statesByWorktree) {
      statesByWorktree = new Map()
      this.statesByClient.set(clientNavigationId, statesByWorktree)
    }
    return statesByWorktree
  }

  /** The top-level tab this client shows in the snapshot's workspace, read without changing its selection. */
  shownTopLevelTabId(
    snapshot: RuntimeMobileSessionTabsResult,
    clientNavigationId: string
  ): string | null {
    const state = this.statesByClient.get(clientNavigationId)?.get(snapshot.worktree)
    // A device that never picked a tab follows the host's selection.
    const activeTabId = state?.shouldPersist ? state.selection.activeTabId : snapshot.activeTabId
    const tab = snapshot.tabs.find((candidate) => candidate.id === activeTabId)
    return tab ? topLevelTabId(tab) : null
  }

  /** A pending chat close loses at its write once a pick lands, not only at its earlier check. */
  protected recordWrite(): void {
    revokeChatCloseFences()
    this.writes++
  }

  /** Moves on every selection write, so a select-then-deselect during a pending close is still seen. */
  revision(): number {
    return this.writes
  }

  /** A client ever shown this workspace, even only its first projection, may hold a draft only its device sees. */
  hasClientSelection(worktreeId: string): boolean {
    return this.statesForWorktree(worktreeId).length > 0
  }

  hasSelectedTab(worktreeId: string, ids: ReadonlySet<string>): boolean {
    return this.statesForWorktree(worktreeId).some(
      ({ shouldPersist, selection }) =>
        shouldPersist &&
        (ids.has(selection.activeTabId ?? '') ||
          Object.values(selection.activeTabIdByGroupId).some((id) => ids.has(id)))
    )
  }

  // Every spelling of the worktree: a guard that misses an alias would fail open.
  private statesForWorktree(worktreeId: string) {
    return [...this.statesByClient.values()].flatMap((worktrees) =>
      [...worktrees].flatMap(([key, state]) => (worktreeIdsEqual(key, worktreeId) ? [state] : []))
    )
  }
}
