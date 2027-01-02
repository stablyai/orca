import { holderOfTabList } from '../../session-tabs/person/person-workspace-target'
import { worktreeIdsEqual } from '#shared/worktree/id'
import { isTeammateViewDevice } from '../../../bots/team-share/teammate-view-caller'
import {
  CLIENT_NAVIGATION_PUBLICATION_EPOCH_SUFFIX,
  type RuntimeMobileSessionTabsResult,
  type RuntimeMobileSessionTabsSnapshot
} from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { PersistedMobileClientTabSelections } from '#shared/orca-profiles/persisted-state-types'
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
import type { StoredClientSessionTabSelection } from './client-session-tab-closed-selection'
import {
  forgetClientSessionTabClient,
  forgetClientSessionTabWorktree,
  hydrateClientSessionTabSelections,
  migrateClientSessionTabWorktree,
  serializeClientSessionTabSelections
} from './client-session-tab-selection-persistence'
import { holdShownClientSessionTab, shownClientTopLevelTabId } from './client-session-tab-shown'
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

/** Reserved key for the host desktop's own explicit tab pick timestamp; never a paired device id. */
export const HOST_DESKTOP_SELECTION_ID = '__orca_host_desktop__'

let explicitPickSeq = 0

/** Monotonic in-process entry sequence for ordering explicit picks within the same millisecond. */
export function nextExplicitPickSeq(): number {
  return ++explicitPickSeq
}

type ExplicitPickMark = { selectedAt: number; seq?: number }

function findWorktreeEntry<T>(
  byClient: ReadonlyMap<string, ReadonlyMap<string, T>>,
  clientId: string,
  worktreeId: string
): T | undefined {
  const byWorktree = byClient.get(clientId)
  const direct = byWorktree?.get(worktreeId)
  if (direct !== undefined || !byWorktree) {
    return direct
  }
  for (const [key, value] of byWorktree) {
    if (worktreeIdsEqual(key, worktreeId)) {
      return value
    }
  }
  return undefined
}

/** A workspace's tab list: the host's (everyone's but teammates' in their own Home), or one teammate's. */
export type SessionTabListName = 'host' | TeammateTabListKey

export function sessionTabListName(owner: TabOwner): SessionTabListName {
  return isTeammateTabList(owner) ? owner : 'host'
}

export class ClientSessionTabSelectionStore {
  private statesByClient = new Map<string, Map<string, StoredClientSessionTabSelection>>()
  private latestExplicitPickByClient = new Map<string, Map<string, ExplicitPickMark>>()
  private closedIndex = createClosedClientWorktreeIndex()
  private persistListener: ((state: PersistedMobileClientTabSelections) => void) | null = null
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
        const selectedAt = this.statesByClient.get(clientId)?.get(worktreeId)?.selection.selectedAt
        if (typeof selectedAt === 'number' && Number.isFinite(selectedAt) && selectedAt > 0) {
          this.recordExplicitWatermark(clientId, worktreeId, selectedAt)
        }
        if (this.closedIndex.identitiesByClient.has(clientId)) {
          this.syncClosedWorktree(clientId, worktreeId, false)
        }
      }
    )
  }

  private getExplicitWatermark(
    clientNavigationId: string,
    worktreeId: string
  ): ExplicitPickMark | undefined {
    return this.latestExplicitPickByClient.get(clientNavigationId)?.get(worktreeId)
  }

  private isNewerOrEqualPick(
    incoming: ExplicitPickMark,
    previous: ExplicitPickMark | undefined
  ): boolean {
    if (!previous) {
      return true
    }
    return incoming.seq !== undefined && previous.seq !== undefined
      ? incoming.seq >= previous.seq
      : incoming.selectedAt >= previous.selectedAt
  }

  private recordExplicitWatermark(
    clientNavigationId: string,
    worktreeId: string,
    selectedAt: number,
    seq?: number
  ): void {
    let byWorktree = this.latestExplicitPickByClient.get(clientNavigationId)
    if (!byWorktree) {
      byWorktree = new Map()
      this.latestExplicitPickByClient.set(clientNavigationId, byWorktree)
    }
    const incoming: ExplicitPickMark = seq !== undefined ? { selectedAt, seq } : { selectedAt }
    if (this.isNewerOrEqualPick(incoming, byWorktree.get(worktreeId))) {
      byWorktree.set(worktreeId, incoming)
    }
  }

  setPersistListener(listener: (state: PersistedMobileClientTabSelections) => void): void {
    this.persistListener = listener
  }

  serialize(): PersistedMobileClientTabSelections {
    return serializeClientSessionTabSelections(this.statesByClient)
  }

  private persistNow = (): void => this.persistListener?.(this.serialize())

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
    const state = existingState ?? unpickedClientSessionTabState()
    const closed = projectWithoutClosedClientSessionTabs(snapshot, state.closedTabIds)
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
    return {
      ...projected.snapshot,
      publicationEpoch: `${snapshot.publicationEpoch}${CLIENT_NAVIGATION_PUBLICATION_EPOCH_SUFFIX}`,
      snapshotVersion: snapshot.snapshotVersion + state.revision
    }
  }

  /** The top-level tab this client shows in the snapshot's workspace, read without changing its selection. */
  shownTopLevelTabId = (snapshot: RuntimeMobileSessionTabsResult, clientNavigationId: string) =>
    shownClientTopLevelTabId(this.statesByClient, snapshot, clientNavigationId)

  activate(
    snapshot: RuntimeMobileSessionTabsResult,
    clientNavigationId: string,
    activeTabId: string,
    options?: { selectedAt?: number; seq?: number }
  ): RuntimeMobileSessionTabsResult {
    const statesByWorktree = this.getStatesByWorktree(clientNavigationId)
    const state = statesByWorktree.get(snapshot.worktree) ?? unpickedClientSessionTabState()
    if (options?.selectedAt !== undefined) {
      const incoming: ExplicitPickMark =
        options.seq !== undefined
          ? { selectedAt: options.selectedAt, seq: options.seq }
          : { selectedAt: options.selectedAt }
      const previous =
        this.getExplicitWatermark(clientNavigationId, snapshot.worktree) ??
        (state.selection.selectedAt !== undefined
          ? { selectedAt: state.selection.selectedAt }
          : undefined)
      if (!this.isNewerOrEqualPick(incoming, previous)) {
        return this.project(snapshot, clientNavigationId)
      }
      this.recordExplicitWatermark(
        clientNavigationId,
        snapshot.worktree,
        options.selectedAt,
        options.seq
      )
    }
    const nextSelection = activateClientSessionTabSelection(
      snapshot,
      state.selection,
      activeTabId,
      options
    )
    const closedTabIds = reopenedClientSessionTabIds(snapshot, state.closedTabIds, activeTabId)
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
    this.persistNow()
    return this.project(snapshot, clientNavigationId)
  }

  /** Finds the newest owner-mobile explicit chat pick strictly newer than the caller's own pick. */
  newestNewerPhoneChatPick(args: {
    worktreeId: string
    snapshot: Pick<RuntimeMobileSessionTabsSnapshot, 'tabs'>
    callerDeviceId?: string
    currentActiveTabId?: string
    currentActiveSessionId?: string
    isOwnerMobileDevice: (deviceId: string) => boolean
  }): {
    deviceId: string
    tabId: string
    sessionId: string
    title: string
    selectedAt: number
  } | null {
    const {
      worktreeId,
      snapshot,
      callerDeviceId,
      currentActiveTabId,
      currentActiveSessionId,
      isOwnerMobileDevice
    } = args
    const findState = (deviceId: string): StoredClientSessionTabSelection | undefined =>
      findWorktreeEntry(this.statesByClient, deviceId, worktreeId)
    const callerKey = callerDeviceId ?? HOST_DESKTOP_SELECTION_ID
    const callerState = findState(callerKey)
    const rawCallerSelectedAt =
      findWorktreeEntry(this.latestExplicitPickByClient, callerKey, worktreeId)?.selectedAt ??
      callerState?.selection.selectedAt
    const callerSelectedAt =
      typeof rawCallerSelectedAt === 'number' &&
      Number.isFinite(rawCallerSelectedAt) &&
      rawCallerSelectedAt > 0
        ? rawCallerSelectedAt
        : 0
    const excludeTabId = currentActiveTabId ?? callerState?.selection.activeTabId ?? null
    let best: {
      deviceId: string
      tabId: string
      sessionId: string
      title: string
      selectedAt: number
    } | null = null
    for (const [deviceId] of this.statesByClient) {
      if (
        deviceId === HOST_DESKTOP_SELECTION_ID ||
        deviceId === callerDeviceId ||
        isTeammateViewDevice(deviceId) ||
        !isOwnerMobileDevice(deviceId)
      ) {
        continue
      }
      const state = findState(deviceId)
      const selectedAt = state?.selection.selectedAt
      const tabId = state?.selection.activeTabId
      if (
        !state ||
        state.selection.selectedAtReplaced === true ||
        typeof selectedAt !== 'number' ||
        !Number.isFinite(selectedAt) ||
        selectedAt <= callerSelectedAt ||
        !tabId ||
        tabId === excludeTabId ||
        state.closedTabIds.has(tabId)
      ) {
        continue
      }
      const tab = snapshot.tabs.find(
        (candidate) => candidate.id === tabId && candidate.type === 'agent-session'
      )
      if (
        !tab ||
        tab.type !== 'agent-session' ||
        (currentActiveSessionId && tab.sessionId === currentActiveSessionId)
      ) {
        continue
      }
      if (
        !best ||
        selectedAt > best.selectedAt ||
        (selectedAt === best.selectedAt && deviceId < best.deviceId)
      ) {
        best = {
          deviceId,
          tabId: tab.id,
          sessionId: tab.sessionId,
          title: tab.title,
          selectedAt
        }
      }
    }
    return best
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
    reopenClosedTabForAllClients(this.statesByClient, this.closedIndex, worktreeId, tabId, sees)
  }

  /** Batch variant for startup/crash recovery: indexes recovered worktrees once and skips empty hidden sets. */
  reopenManyForAllClients(
    tabIdsByWorktree: ReadonlyMap<string, ReadonlySet<string>>,
    list: SessionTabListName = 'host'
  ): void {
    const sees = (key: string, client: string): boolean => this.seesList(key, list)(client)
    reopenManyClosedTabsForAllClients(this.statesByClient, this.closedIndex, tabIdsByWorktree, sees)
  }

  /** Call before a chat is closed for its replacement; see `holdShownClientSessionTab`. */
  holdShownTab = (worktreeId: string, tabId: string): ((nextTabId: string) => boolean) =>
    holdShownClientSessionTab(this.statesByClient, worktreeId, tabId, this.persistNow)

  /** `onlyClient`: a tab in no list but that client's. */
  forgetTabs(
    worktreeId: string,
    tabIds: readonly string[],
    list: SessionTabListName = 'host',
    onlyClient?: string
  ): void {
    if (
      tabIds.length > 0 &&
      forgetClosedClientSessionTabsByWorktree(
        this.statesByClient,
        this.closedIndex,
        worktreeId,
        tabIds,
        onlyClient ? (client) => client === onlyClient : this.seesList(worktreeId, list)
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
      if (clientNavigationId === HOST_DESKTOP_SELECTION_ID) {
        continue
      }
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
    this.latestExplicitPickByClient.delete(clientNavigationId)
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
            const oldMark = this.latestExplicitPickByClient.get(clientId)?.get(oldWorktreeId)
            if (oldMark !== undefined) {
              this.latestExplicitPickByClient.get(clientId)?.delete(oldWorktreeId)
              this.recordExplicitWatermark(clientId, newWorktreeId, oldMark.selectedAt, oldMark.seq)
            }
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
        (clientId) => {
          this.latestExplicitPickByClient.get(clientId)?.delete(worktreeId)
          this.syncClosedWorktree(clientId, worktreeId, false)
        }
      )
    ) {
      this.persistNow()
    }
  }
}
