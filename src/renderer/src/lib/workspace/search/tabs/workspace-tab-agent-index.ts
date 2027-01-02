import { readRecordChanges } from '@/store/record-transitions/keyed-record-change-reads'
import { isIndexKey } from '@/store/record-transitions/keyed-record-index-keys'
import {
  collectLiveMetadata,
  collectSleepingMetadata,
  getPaneKeyTabId,
  type IndexedAgentEntry,
  type WorkspaceTabAgentMetadataState
} from './workspace-tab-agent-metadata'

type IndexedPane = { tabId: string; entry: IndexedAgentEntry; live: boolean; order: number }

type LiveEntry = ReturnType<WorkspaceTabAgentMetadataState['agentStatusByPaneKey']['get']>
type SleepingEntry = WorkspaceTabAgentMetadataState['sleepingAgentSessionsByPaneKey'][string]

/** Live panes first; sleeping ones in the order an object would list their keys. */
function comparePanes(a: IndexedPane, b: IndexedPane): number {
  if (a.live !== b.live) {
    return a.live ? -1 : 1
  }
  if (!a.live) {
    const aKey = a.entry.paneKey
    const bKey = b.entry.paneKey
    const aNumeric = isIndexKey(aKey)
    const bNumeric = isIndexKey(bKey)
    if (aNumeric || bNumeric) {
      return aNumeric && bNumeric ? Number(aKey) - Number(bKey) : aNumeric ? -1 : 1
    }
  }
  return a.order - b.order
}

/** Palette-local projection; authoritative rows and their existing change signals own invalidation. */
export function createWorkspaceTabAgentIndex() {
  let previous: WorkspaceTabAgentMetadataState | undefined
  let cursor = 0
  let nextOrder = 0
  const liveOrder = new Map<string, number>()
  const sleepingOrder = new Map<string, number>()
  const records = new Map<string, readonly unknown[]>()
  const panes = new Map<string, IndexedPane>()
  const buckets = new Map<string, Map<string, IndexedPane>>()
  const index = new Map<string, readonly IndexedAgentEntry[]>()

  /** Adds the pane keys that changed since the last update; false when that is unknown. */
  const collectChangedKeys = (
    state: WorkspaceTabAgentMetadataState,
    keys: Set<string>
  ): boolean => {
    const statuses = state.agentStatusByPaneKey
    if (!previous || !statuses.sharesOwner(previous.agentStatusByPaneKey)) {
      return false
    }
    const changed = statuses.projection.changesSince(cursor)
    changed?.forEach((key) => keys.add(key))
    const sleeping = readRecordChanges(
      state.sleepingAgentSessionsByPaneKey,
      previous.sleepingAgentSessionsByPaneKey
    )
    if (sleeping?.kind === 'full-resync') {
      return false
    }
    if (sleeping) {
      for (const key of sleeping.added) {
        sleepingOrder.set(key, nextOrder++)
      }
      sleeping.keys.forEach((key) => keys.add(key))
    }
    return changed !== null
  }

  const restart = (state: WorkspaceTabAgentMetadataState, keys: Set<string>): void => {
    records.clear()
    panes.clear()
    buckets.clear()
    index.clear()
    liveOrder.clear()
    sleepingOrder.clear()
    nextOrder = 0
    for (const key of state.agentStatusByPaneKey.keys()) {
      liveOrder.set(key, nextOrder++)
      keys.add(key)
    }
    for (const key of Object.keys(state.sleepingAgentSessionsByPaneKey)) {
      sleepingOrder.set(key, nextOrder++)
      keys.add(key)
    }
  }

  /** A pane keeps its place while its entry only changes, and loses it when the entry goes. */
  const updateOrders = (key: string, isLive: boolean, isSleeping: boolean): void => {
    if (!isLive) {
      liveOrder.delete(key)
    }
    if (!isSleeping) {
      sleepingOrder.delete(key)
    }
    if (isLive && !liveOrder.has(key)) {
      liveOrder.set(key, nextOrder++)
    }
    if (isSleeping && !sleepingOrder.has(key)) {
      sleepingOrder.set(key, nextOrder++)
    }
  }

  const placePane = (
    key: string,
    paneTab: string | null | undefined,
    live: LiveEntry,
    sleeping: SleepingEntry | undefined
  ): string | null => {
    const liveTabId = live && (live.tabId || paneTab)
    const record = liveTabId ? live : sleeping
    const tabId = liveTabId || (sleeping && (sleeping.tabId || paneTab))
    if (!record || !tabId) {
      return null
    }
    const pane: IndexedPane = {
      tabId,
      live: !!liveTabId,
      order: (liveTabId ? liveOrder : sleepingOrder).get(key)!,
      entry: {
        paneKey: key,
        worktreeId: record.worktreeId,
        connectionId: record.connectionId,
        metadata: {
          paneKey: key,
          ...(liveTabId ? collectLiveMetadata(live!) : collectSleepingMetadata(sleeping!))
        }
      }
    }
    panes.set(key, pane)
    let bucket = buckets.get(tabId)
    if (!bucket) {
      buckets.set(tabId, (bucket = new Map()))
    }
    bucket.set(key, pane)
    return tabId
  }

  /** Files the pane under its tab again and adds every tab it was or is in to `dirtyTabs`. */
  const reindexPane = (
    state: WorkspaceTabAgentMetadataState,
    key: string,
    dirtyTabs: Set<string>
  ): void => {
    const paneTab = getPaneKeyTabId(key)
    if (paneTab) {
      dirtyTabs.add(paneTab)
    }
    const live = state.agentStatusByPaneKey.get(key)
    const sleeping = state.sleepingAgentSessionsByPaneKey[key]
    const priorRecords = records.get(key)
    if (priorRecords && priorRecords[0] === live && priorRecords[1] === sleeping) {
      const tabId = panes.get(key)?.tabId
      if (tabId) {
        dirtyTabs.add(tabId)
      }
      return
    }
    if (live || sleeping) {
      records.set(key, [live, sleeping])
    } else {
      records.delete(key)
    }
    const before = panes.get(key)
    if (before) {
      buckets.get(before.tabId)?.delete(key)
      dirtyTabs.add(before.tabId)
      panes.delete(key)
    }
    updateOrders(key, !!live, !!sleeping)
    const tabId = placePane(key, paneTab, live, sleeping)
    if (tabId) {
      dirtyTabs.add(tabId)
    }
  }

  const publishTab = (tabId: string): void => {
    const bucket = buckets.get(tabId)
    if (!bucket?.size) {
      buckets.delete(tabId)
      index.delete(tabId)
      return
    }
    index.set(
      tabId,
      [...bucket.values()].sort(comparePanes).map((pane) => pane.entry)
    )
  }

  return {
    index,
    /** The tabs whose entries may differ, or null after a rebuild. */
    update(state: WorkspaceTabAgentMetadataState): ReadonlySet<string> | null {
      const { projection } = state.agentStatusByPaneKey
      const keys = new Set<string>()
      const isIncremental = collectChangedKeys(state, keys)
      if (!isIncremental) {
        restart(state, keys)
      }
      const dirtyTabs = new Set<string>()
      for (const key of keys) {
        reindexPane(state, key, dirtyTabs)
      }
      for (const tabId of dirtyTabs) {
        publishTab(tabId)
      }
      previous = state
      cursor = projection.changeCursor()
      return isIncremental ? dirtyTabs : null
    }
  }
}
