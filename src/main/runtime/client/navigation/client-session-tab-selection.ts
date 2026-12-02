import {
  CLIENT_NAVIGATION_PUBLICATION_EPOCH_SUFFIX,
  type RuntimeMobileSessionTabsResult
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { revokeChatCloseFences } from '../../agent-session/agent-session-publication-fence'
import type {
  PersistedMobileClientTabSelection,
  PersistedMobileClientTabSelections
} from '../../../../shared/orca-profiles/persisted-state-types'
import {
  forgetClosedClientSessionTabsByWorktree,
  projectWithoutClosedClientSessionTabs
} from './client-session-tab-closed-selection'
import type { StoredClientSessionTabSelection } from './client-session-tab-closed-selection'
import { normalizePersistedMobileClientTabSelections } from './client-session-tab-selection-persistence'
import {
  deriveClientSessionTabSelection,
  emptyClientSessionTabSelection,
  projectClientSessionTabSelection,
  activateClientSessionTabSelection,
  topLevelTabId
} from './client-session-tab-selection-projection'

export class ClientSessionTabSelectionStore {
  private statesByClient = new Map<string, Map<string, StoredClientSessionTabSelection>>()
  private persistListener:
    | ((state: PersistedMobileClientTabSelections, options: { durable: boolean }) => void)
    | null = null
  // Without a pairing registry no phone can have been shown anything.
  private unrecordedExposure: () => boolean = () => false

  // Persist across host restart so phones do not snap back to the first tab.
  hydrate(persisted: PersistedMobileClientTabSelections): void {
    for (const [clientNavigationId, selectionsByWorktree] of Object.entries(
      normalizePersistedMobileClientTabSelections(persisted)
    )) {
      const statesByWorktree = this.getStatesByWorktree(clientNavigationId)
      for (const [worktreeId, selection] of Object.entries(selectionsByWorktree)) {
        const { exposedOnly, ...picked } = selection
        statesByWorktree.set(worktreeId, {
          selection: exposedOnly ? emptyClientSessionTabSelection() : picked,
          revision: 0,
          shouldPersist: !exposedOnly,
          closedTabIds: new Set()
        })
      }
    }
  }

  /** A phone paired on an older host was shown workspaces this store never recorded; unknown counts as shown. */
  setUnrecordedExposureSource(source: () => boolean): void {
    this.unrecordedExposure = source
  }

  setPersistListener(
    listener: (state: PersistedMobileClientTabSelections, options: { durable: boolean }) => void
  ): void {
    this.persistListener = listener
  }

  serialize(): PersistedMobileClientTabSelections {
    const persisted: PersistedMobileClientTabSelections = {}
    for (const [clientNavigationId, statesByWorktree] of this.statesByClient) {
      const entries: Record<string, PersistedMobileClientTabSelection> = {}
      for (const [worktreeId, state] of statesByWorktree) {
        // An exposure is kept too: the phone may hold a draft for this workspace across a host restart.
        entries[worktreeId] = state.shouldPersist
          ? state.selection
          : { ...emptyClientSessionTabSelection(), exposedOnly: true }
      }
      if (Object.keys(entries).length > 0) {
        persisted[clientNavigationId] = entries
      }
    }
    return persisted
  }

  private writes = 0

  private persistNow(durable = false): void {
    this.persistListener?.(this.serialize(), { durable })
  }

  private getStatesByWorktree(
    clientNavigationId: string
  ): Map<string, StoredClientSessionTabSelection> {
    let statesByWorktree = this.statesByClient.get(clientNavigationId)
    if (!statesByWorktree) {
      statesByWorktree = new Map()
      this.statesByClient.set(clientNavigationId, statesByWorktree)
    }
    return statesByWorktree
  }

  project(
    snapshot: RuntimeMobileSessionTabsResult,
    clientNavigationId?: string
  ): RuntimeMobileSessionTabsResult {
    if (!clientNavigationId) {
      return snapshot
    }
    const statesByWorktree = this.getStatesByWorktree(clientNavigationId)
    const existingState = statesByWorktree.get(snapshot.worktree)
    const state = existingState ?? {
      selection: emptyClientSessionTabSelection(),
      revision: 0,
      shouldPersist: false,
      closedTabIds: new Set<string>()
    }
    const closed = projectWithoutClosedClientSessionTabs(snapshot, state.closedTabIds)
    const exposes = !existingState && closed.snapshot.tabs.length > 0
    if (exposes) {
      // A first projection exposes the workspace to this device's composer, so it guards like a pick.
      this.recordWrite()
    }
    if (closed.snapshot.tabs.length === 0) {
      if (existingState) {
        statesByWorktree.set(snapshot.worktree, {
          ...state,
          closedTabIds: closed.retainedClosedTabIds
        })
      }
      // Empty startup topology must not erase hydrated selections.
      return {
        ...closed.snapshot,
        publicationEpoch: `${snapshot.publicationEpoch}${CLIENT_NAVIGATION_PUBLICATION_EPOCH_SUFFIX}`,
        snapshotVersion: snapshot.snapshotVersion + state.revision
      }
    }
    // Follow the host until this device first picks a tab; never move it mid-visit.
    const selection = state.shouldPersist
      ? state.selection
      : deriveClientSessionTabSelection(closed.snapshot)
    const projected = projectClientSessionTabSelection(
      closed.snapshot,
      selection,
      state.topologyBeforeClose
    )
    // Guest swaps briefly omit tabs; do not overwrite the explicit pick with a persistent fallback.
    const selectionSurvived =
      !selection.activeTabId || closed.snapshot.tabs.some((tab) => tab.id === selection.activeTabId)
    statesByWorktree.set(snapshot.worktree, {
      selection: selectionSurvived ? projected.selection : selection,
      revision: state.revision,
      shouldPersist: state.shouldPersist,
      closedTabIds: closed.retainedClosedTabIds,
      // Freeze missing-pick topology so close fallback remains stable across snapshots.
      topologyBeforeClose: selectionSurvived
        ? { tabGroups: closed.snapshot.tabGroups, tabGroupLayout: closed.snapshot.tabGroupLayout }
        : state.topologyBeforeClose
    })
    if (exposes) {
      // Written now, not after the debounce: after a crash the guard must still know it was shown.
      this.persistNow(true)
    }
    return {
      ...projected.snapshot,
      publicationEpoch: `${snapshot.publicationEpoch}${CLIENT_NAVIGATION_PUBLICATION_EPOCH_SUFFIX}`,
      snapshotVersion: snapshot.snapshotVersion + state.revision
    }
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
  private recordWrite(): void {
    revokeChatCloseFences()
    this.writes++
  }

  /** Moves on every selection write, so a select-then-deselect during a pending close is still seen. */
  revision(): number {
    return this.writes
  }

  /** A paired client that was ever shown this workspace, even only its first projection, may hold an unsent draft only its own device can see. */
  hasClientSelection(worktreeId: string): boolean {
    if (this.unrecordedExposure()) {
      return true
    }
    for (const worktrees of this.statesByClient.values()) {
      if (worktrees.has(worktreeId)) {
        return true
      }
    }
    return false
  }

  hasSelectedTab(worktreeId: string, ids: ReadonlySet<string>): boolean {
    for (const worktrees of this.statesByClient.values()) {
      const state = worktrees.get(worktreeId)
      const selection = state?.selection
      if (
        state?.shouldPersist &&
        selection &&
        (ids.has(selection.activeTabId ?? '') ||
          Object.values(selection.activeTabIdByGroupId).some((id) => ids.has(id)))
      ) {
        return true
      }
    }
    return false
  }

  activate(
    snapshot: RuntimeMobileSessionTabsResult,
    clientNavigationId: string,
    activeTabId: string
  ): RuntimeMobileSessionTabsResult {
    const statesByWorktree = this.getStatesByWorktree(clientNavigationId)
    const state = statesByWorktree.get(snapshot.worktree) ?? {
      selection: emptyClientSessionTabSelection(),
      revision: 0,
      shouldPersist: false,
      closedTabIds: new Set<string>()
    }
    const nextSelection = activateClientSessionTabSelection(snapshot, state.selection, activeTabId)
    this.recordWrite()
    statesByWorktree.set(snapshot.worktree, {
      ...state,
      selection: nextSelection,
      revision: state.revision + 1,
      shouldPersist: true,
      closedTabIds: this.reopenedTabIds(snapshot, state.closedTabIds, activeTabId)
    })
    this.persistNow()
    return this.project(snapshot, clientNavigationId)
  }

  private reopenedTabIds(
    snapshot: RuntimeMobileSessionTabsResult,
    previous: ReadonlySet<string>,
    tabId: string
  ): Set<string> {
    const tab = snapshot.tabs.find((candidate) => candidate.id === tabId)
    const closedTabIds = new Set(previous)
    closedTabIds.delete(tabId)
    if (tab) {
      closedTabIds.delete(topLevelTabId(tab))
    }
    return closedTabIds
  }

  reopen(
    snapshot: RuntimeMobileSessionTabsResult,
    clientNavigationId: string,
    tabId: string
  ): RuntimeMobileSessionTabsResult {
    // Establish the caller's current selection before changing visibility.
    this.project(snapshot, clientNavigationId)
    const states = this.getStatesByWorktree(clientNavigationId)
    const state = states.get(snapshot.worktree)
    if (state) {
      this.recordWrite()
      states.set(snapshot.worktree, {
        ...state,
        revision: state.revision + 1,
        closedTabIds: this.reopenedTabIds(snapshot, state.closedTabIds, tabId)
      })
    }
    return this.project(snapshot, clientNavigationId)
  }

  /** The host published this tab again (a chat keeps its id), so no client may keep hiding it. */
  reopenForAllClients(worktreeId: string, tabId: string): void {
    for (const statesByWorktree of this.statesByClient.values()) {
      const state = statesByWorktree.get(worktreeId)
      if (!state?.closedTabIds.has(tabId)) {
        continue
      }
      const closedTabIds = new Set(state.closedTabIds)
      closedTabIds.delete(tabId)
      this.recordWrite()
      statesByWorktree.set(worktreeId, { ...state, revision: state.revision + 1, closedTabIds })
    }
  }

  forgetTabs(worktreeId: string, tabIds: readonly string[]): void {
    if (tabIds.length === 0) {
      return
    }
    if (forgetClosedClientSessionTabsByWorktree(this.statesByClient, worktreeId, tabIds)) {
      this.persistNow()
    }
  }

  forgetClient(clientNavigationId: string): void {
    // Every stored state is persisted, exposures included.
    if (this.statesByClient.delete(clientNavigationId)) {
      this.persistNow()
    }
  }

  migrateWorktree(oldWorktreeId: string, newWorktreeId: string): void {
    if (oldWorktreeId === newWorktreeId) {
      return
    }
    let changed = false
    for (const statesByWorktree of this.statesByClient.values()) {
      const state = statesByWorktree.get(oldWorktreeId)
      if (!state) {
        continue
      }
      statesByWorktree.set(newWorktreeId, state)
      statesByWorktree.delete(oldWorktreeId)
      changed = true
    }
    if (changed) {
      this.persistNow()
    }
  }

  forgetWorktree(worktreeId: string): void {
    let changed = false
    for (const [clientNavigationId, statesByWorktree] of this.statesByClient) {
      const state = statesByWorktree.get(worktreeId)
      changed = Boolean(state) || changed
      statesByWorktree.delete(worktreeId)
      if (statesByWorktree.size === 0) {
        this.statesByClient.delete(clientNavigationId)
      }
    }
    if (changed) {
      this.persistNow()
    }
  }
}
