import { holderOfTabList } from '../../session-tabs/person/person-workspace-target'
import {
  CLIENT_NAVIGATION_PUBLICATION_EPOCH_SUFFIX,
  type RuntimeMobileSessionTabsResult
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { PersistedMobileClientTabSelections } from '../../../../shared/orca-profiles/persisted-state-types'
import {
  clearClosedClientIndexForClient,
  createClosedClientWorktreeIndex,
  forgetClosedClientSessionTabsByWorktree,
  projectWithoutClosedClientSessionTabs,
  reopenClosedTabForAllClients,
  reopenManyClosedTabsForAllClients,
  reopenedClientSessionTabIds,
  syncClosedClientWorktreeIndex,
  unpickedClientSessionTabState
} from './client-session-tab-closed-selection'
import { ClientSessionTabSelectionStates } from './client-session-tab-selection-states'
import {
  forgetClientSessionTabClient,
  forgetClientSessionTabWorktree,
  hydrateClientSessionTabSelections,
  migrateClientSessionTabWorktree
} from './client-session-tab-selection-persistence'
import {
  isTeammateTabList,
  type TabOwner,
  type TeammateTabListKey
} from '../../../bots/team-share/teammate-rules'
import {
  deriveClientSessionTabSelection,
  emptyClientSessionTabSelection,
  projectClientSessionTabSelection,
  activateClientSessionTabSelection
} from './client-session-tab-selection-projection'

/** A workspace's tab list: the host's (everyone's but teammates' in their own Home), or one teammate's. */
export type SessionTabListName = 'host' | TeammateTabListKey

export function sessionTabListName(owner: TabOwner): SessionTabListName {
  return isTeammateTabList(owner) ? owner : 'host'
}

export class ClientSessionTabSelectionStore extends ClientSessionTabSelectionStates {
  private closedIndex = createClosedClientWorktreeIndex()
  // Whose list each client sees in a workspace (`tabOwnerOf`); a list's change touches only its clients.
  // null: not known yet (an agent's Home before the share devices load), so no bulk change touches it.
  private listOf: (clientNavigationId: string, worktreeId: string) => TabOwner | null = () =>
    'shared'

  setTabOwnerResolver = (
    listOf: (clientNavigationId: string, worktreeId: string) => TabOwner | null
  ): void => {
    this.listOf = listOf
  }

  // Whether a client follows the list's own selection until it picks: only its holder's own devices.
  private followsList: (clientNavigationId: string, worktreeId: string) => boolean = () => true

  setListFollowerResolver = (
    followsList: (clientNavigationId: string, worktreeId: string) => boolean
  ): void => {
    this.followsList = followsList
  }

  private seesList(worktreeId: string, list: SessionTabListName): (client: string) => boolean {
    // A teammate's own workspace holds one list only, theirs, whichever list a caller names.
    const seen = holderOfTabList(worktreeId).holder ?? list
    return (client) => {
      const owner = this.listOf(client, worktreeId)
      return owner !== null && sessionTabListName(owner) === seen
    }
  }

  private syncClosedWorktree(clientId: string, worktreeId: string, hasClosed: boolean): void {
    syncClosedClientWorktreeIndex(this.closedIndex, clientId, worktreeId, hasClosed)
  }

  // Persist across host restart so phones do not snap back to the first tab.
  hydrate(persisted: PersistedMobileClientTabSelections): void {
    hydrateClientSessionTabSelections(
      persisted,
      (clientId) => this.getStatesByWorktree(clientId),
      (clientId, worktreeId) => {
        if (this.closedIndex.identitiesByClient.has(clientId)) {
          this.syncClosedWorktree(clientId, worktreeId, false)
        }
      }
    )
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
    const state = existingState ?? unpickedClientSessionTabState()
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
        if (state.closedTabIds.size > 0 && closed.retainedClosedTabIds.size === 0) {
          this.syncClosedWorktree(clientNavigationId, snapshot.worktree, false)
        }
      }
      // Empty startup topology must not erase hydrated selections.
      return {
        ...closed.snapshot,
        publicationEpoch: `${snapshot.publicationEpoch}${CLIENT_NAVIGATION_PUBLICATION_EPOCH_SUFFIX}`,
        snapshotVersion: snapshot.snapshotVersion + state.revision
      }
    }
    // Follow the host until this device first picks a tab; never move it mid-visit. A device of
    // someone else's list keeps what it first saw: another person's pick never moves its screen.
    const pins = !state.shouldPersist && !this.followsList(clientNavigationId, snapshot.worktree)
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
      shouldPersist: state.shouldPersist || pins,
      closedTabIds: closed.retainedClosedTabIds,
      // Freeze missing-pick topology so close fallback remains stable across snapshots.
      topologyBeforeClose: selectionSurvived
        ? { tabGroups: closed.snapshot.tabGroups, tabGroupLayout: closed.snapshot.tabGroupLayout }
        : state.topologyBeforeClose
    })
    if (state.closedTabIds.size > 0 && closed.retainedClosedTabIds.size === 0) {
      this.syncClosedWorktree(clientNavigationId, snapshot.worktree, false)
    }
    if (exposes) {
      // Written now, not after the debounce: after a crash the guard must still know it was shown.
      this.persistNow(true, () => statesByWorktree.delete(snapshot.worktree))
    }
    return {
      ...projected.snapshot,
      publicationEpoch: `${snapshot.publicationEpoch}${CLIENT_NAVIGATION_PUBLICATION_EPOCH_SUFFIX}`,
      snapshotVersion: snapshot.snapshotVersion + state.revision
    }
  }

  activate(
    snapshot: RuntimeMobileSessionTabsResult,
    clientNavigationId: string,
    activeTabId: string
  ): RuntimeMobileSessionTabsResult {
    const statesByWorktree = this.getStatesByWorktree(clientNavigationId)
    const existing = statesByWorktree.get(snapshot.worktree)
    const state = existing ?? unpickedClientSessionTabState()
    const nextSelection = activateClientSessionTabSelection(snapshot, state.selection, activeTabId)
    const closedTabIds = reopenedClientSessionTabIds(snapshot, state.closedTabIds, activeTabId)
    this.recordWrite()
    statesByWorktree.set(snapshot.worktree, {
      ...state,
      selection: nextSelection,
      revision: state.revision + 1,
      shouldPersist: true,
      closedTabIds
    })
    if (state.closedTabIds.size > 0 && closedTabIds.size === 0) {
      this.syncClosedWorktree(clientNavigationId, snapshot.worktree, false)
    }
    // A first pick exposes the workspace just like a first projection.
    this.persistNow(!existing, () => !existing && statesByWorktree.delete(snapshot.worktree))
    return this.project(snapshot, clientNavigationId)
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
      const closedTabIds = reopenedClientSessionTabIds(snapshot, state.closedTabIds, tabId)
      this.recordWrite()
      states.set(snapshot.worktree, {
        ...state,
        revision: state.revision + 1,
        closedTabIds
      })
      if (state.closedTabIds.size > 0 && closedTabIds.size === 0) {
        this.syncClosedWorktree(clientNavigationId, snapshot.worktree, false)
      }
    }
    return this.project(snapshot, clientNavigationId)
  }

  /** The host published this tab again (a chat keeps its id), so no client may keep hiding it. */
  reopenForAllClients(worktreeId: string, tabId: string, list: SessionTabListName = 'host'): void {
    const sees = this.seesList(worktreeId, list)
    if (
      reopenClosedTabForAllClients(this.statesByClient, this.closedIndex, worktreeId, tabId, sees)
    ) {
      this.recordWrite()
    }
  }

  /** Batch variant for startup/crash recovery: indexes recovered worktrees once and skips empty hidden sets. */
  reopenManyForAllClients(
    tabIdsByWorktree: ReadonlyMap<string, ReadonlySet<string>>,
    list: SessionTabListName = 'host'
  ): void {
    const sees = (key: string, client: string): boolean => this.seesList(key, list)(client)
    if (
      reopenManyClosedTabsForAllClients(
        this.statesByClient,
        this.closedIndex,
        tabIdsByWorktree,
        sees
      )
    ) {
      this.recordWrite()
    }
  }

  forgetTabs(
    worktreeId: string,
    tabIds: readonly string[],
    list: SessionTabListName = 'host'
  ): void {
    if (
      tabIds.length > 0 &&
      forgetClosedClientSessionTabsByWorktree(
        this.statesByClient,
        this.closedIndex,
        worktreeId,
        tabIds,
        this.seesList(worktreeId, list)
      )
    ) {
      this.persistNow()
    }
  }

  /** After a close: every client of the list (offline ones too) moves its pick by the close rule now,
   *  so none returns to the closed tab when it opens again. */
  settleClosedTabs(snapshot: RuntimeMobileSessionTabsResult, list: SessionTabListName): void {
    const sees = this.seesList(snapshot.worktree, list)
    for (const [clientNavigationId, statesByWorktree] of this.statesByClient) {
      const state = statesByWorktree.get(snapshot.worktree)
      if (!state || !sees(clientNavigationId)) {
        continue
      }
      if (snapshot.tabs.length === 0) {
        // Nothing is left to hide, so a tab that opens here again shows on every device.
        statesByWorktree.set(snapshot.worktree, {
          ...state,
          selection: emptyClientSessionTabSelection(),
          closedTabIds: new Set(),
          revision: state.revision + 1
        })
        if (state.closedTabIds.size > 0) {
          this.syncClosedWorktree(clientNavigationId, snapshot.worktree, false)
        }
      } else {
        this.project(snapshot, clientNavigationId)
      }
    }
    this.persistNow()
  }

  forgetClient(clientNavigationId: string): void {
    clearClosedClientIndexForClient(this.closedIndex, clientNavigationId)
    if (forgetClientSessionTabClient(this.statesByClient, clientNavigationId)) {
      this.persistNow()
    }
  }

  migrateWorktree(oldWorktreeId: string, newWorktreeId: string): void {
    this.migrateWorktrees([[oldWorktreeId, newWorktreeId]])
  }

  migrateWorktrees(pairs: readonly (readonly [string, string])[]): void {
    let changed = false
    for (const [oldWorktreeId, newWorktreeId] of pairs) {
      if (oldWorktreeId === newWorktreeId) {
        continue
      }
      changed =
        migrateClientSessionTabWorktree(
          this.statesByClient,
          oldWorktreeId,
          newWorktreeId,
          (clientId, state) => {
            this.syncClosedWorktree(clientId, oldWorktreeId, false)
            this.syncClosedWorktree(clientId, newWorktreeId, state.closedTabIds.size > 0)
          }
        ) || changed
    }
    if (changed) {
      this.persistNow()
    }
  }

  forgetWorktree(worktreeId: string, list: SessionTabListName = 'host'): void {
    if (
      forgetClientSessionTabWorktree(
        this.statesByClient,
        worktreeId,
        this.seesList(worktreeId, list),
        (clientId) => this.syncClosedWorktree(clientId, worktreeId, false)
      )
    ) {
      this.persistNow()
    }
  }
}
