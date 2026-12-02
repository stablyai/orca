import { ReverseIndexedMap } from '../../../../shared/collections/reverse-indexed-map'
import { isNativeLocalLocation } from '../../../../shared/execution-host/execution-host'
import { worktreeIdentityKey } from '../../../../shared/worktree/id'
import type { AgentSessionStoreState } from './agent-session-store-state'

/** Index committed visible tabs by local workspace, including readable locations on legacy rows. */
export class AgentSessionWorkspaceTabIndex {
  private readonly tabs = new ReverseIndexedMap<string, string, string>(
    (workspace) => [workspace],
    (before, after) => before === after
  )

  readonly legacyIds: ReadonlySet<string>

  constructor(state: AgentSessionStoreState, legacyIds: readonly string[]) {
    this.legacyIds = new Set(legacyIds)
    this.rebuild(state)
  }

  sessions(workspaceId: string): ReadonlySet<string> {
    return this.tabs.keysFor(worktreeIdentityKey(workspaceId))
  }

  apply(
    before: AgentSessionStoreState,
    state: AgentSessionStoreState,
    affectedIds: Iterable<string>
  ): void {
    if ((before.sessionTabs === null) !== (state.sessionTabs === null)) {
      this.rebuild(state)
      return
    }
    for (const id of affectedIds) {
      this.index(state, id)
    }
  }

  private rebuild(state: AgentSessionStoreState): void {
    this.tabs.clear()
    for (const id of state.sessionTabs?.sessionIds() ?? this.legacyIds) {
      this.index(state, id)
    }
  }

  private index(state: AgentSessionStoreState, id: string): void {
    const visible = state.sessionTabs
      ? state.sessionTabs.tabIdFor(id) !== undefined
      : this.legacyIds.has(id)
    const location = visible
      ? (state.records.get(id)?.location ?? state.unreadableRecords.get(id)?.conversation?.location)
      : undefined
    if (location && isNativeLocalLocation(location)) {
      this.tabs.set(id, worktreeIdentityKey(location.workspaceId))
    } else {
      this.tabs.delete(id)
    }
  }
}
