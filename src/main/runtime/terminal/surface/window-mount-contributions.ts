// Per-window mount and non-main surface contributions, merged incrementally so a window's
// graph sync touches only that window's panes and keeps unchanged leaf references intact.

import type {
  RuntimeMountedLeaf,
  RuntimeSyncedLeaf,
  RuntimeSyncedTab,
  RuntimeSyncWindowGraph
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'

type MountedEntry = {
  windowId: number
  leaf: RuntimeMountedLeaf
  order: number
}

type WindowContribution = {
  mountedByKey: Map<string, RuntimeMountedLeaf>
  tabs: RuntimeSyncedTab[]
  leaves: RuntimeSyncedLeaf[]
  listedTabIds: Set<string>
}

const EMPTY_TABS: RuntimeSyncedTab[] = []
const EMPTY_LEAVES: RuntimeSyncedLeaf[] = []
const EMPTY_MOUNTED_KEYS: ReadonlySet<string> = new Set()

function mountedLeafKey(leaf: Pick<RuntimeMountedLeaf, 'tabId' | 'leafId'>): string {
  return `${leaf.tabId}::${leaf.leafId}`
}

function sameMountedLeaf(a: RuntimeMountedLeaf, b: RuntimeMountedLeaf): boolean {
  return (
    a.tabId === b.tabId &&
    a.leafId === b.leafId &&
    a.paneRuntimeId === b.paneRuntimeId &&
    a.parked === b.parked &&
    a.paneTitle === b.paneTitle &&
    a.paneTitleAuthoritativeRevision === b.paneTitleAuthoritativeRevision
  )
}

function outranks(candidate: MountedEntry, current: MountedEntry): boolean {
  const candidateActive = !candidate.leaf.parked
  const currentActive = !current.leaf.parked
  if (candidateActive !== currentActive) {
    return candidateActive
  }
  return candidate.order > current.order
}

export class WindowMountContributions {
  private readonly byWindow = new Map<number, WindowContribution>()
  private readonly primaryByKey = new Map<string, MountedEntry>()
  /** Only populated when >1 live window concurrently reports the same leaf key. */
  private readonly overflowByKey = new Map<string, Map<number, MountedEntry>>()
  /** Merged view handed directly to surface composition; keeps object identity for unchanged leaves. */
  private readonly mergedMountedMap = new Map<string, RuntimeMountedLeaf>()
  private readonly changedMountedKeys = new Set<string>()
  private readonly tabListCountByTabId = new Map<string, number>()
  private readonly windowsWithTabs = new Set<number>()
  private readonly windowsWithLeaves = new Set<number>()
  private order = 0

  get mergedMounted(): ReadonlyMap<string, RuntimeMountedLeaf> {
    return this.mergedMountedMap
  }

  get hasAnyWindow(): boolean {
    return this.byWindow.size > 0
  }

  /** Returns and clears the leaf keys whose merged mounted entry changed since the last drain. */
  takeChangedMountedKeys(): ReadonlySet<string> {
    if (this.changedMountedKeys.size === 0) {
      return EMPTY_MOUNTED_KEYS
    }
    const taken = new Set(this.changedMountedKeys)
    this.changedMountedKeys.clear()
    return taken
  }

  recordWindow(windowId: number, graph: RuntimeSyncWindowGraph): void {
    let contribution = this.byWindow.get(windowId)
    if (!contribution) {
      contribution = {
        mountedByKey: new Map(),
        tabs: EMPTY_TABS,
        leaves: EMPTY_LEAVES,
        listedTabIds: new Set()
      }
      this.byWindow.set(windowId, contribution)
    }

    const nextMounted = graph.mountedLeaves ?? []
    const seenKeys = new Set<string>()
    const nextListedTabIds = new Set<string>()

    for (const incoming of nextMounted) {
      const key = mountedLeafKey(incoming)
      seenKeys.add(key)
      nextListedTabIds.add(incoming.tabId)
      const previous = contribution.mountedByKey.get(key)
      if (previous && sameMountedLeaf(previous, incoming)) {
        continue
      }
      contribution.mountedByKey.set(key, incoming)
      this.upsertMountedEntry(key, { windowId, leaf: incoming, order: ++this.order })
    }

    for (const oldKey of Array.from(contribution.mountedByKey.keys())) {
      if (!seenKeys.has(oldKey)) {
        contribution.mountedByKey.delete(oldKey)
        this.removeMountedEntry(oldKey, windowId)
      }
    }

    contribution.tabs = graph.tabs
    contribution.leaves = graph.leaves
    if (graph.tabs.length > 0) {
      this.windowsWithTabs.add(windowId)
      for (const tab of graph.tabs) {
        nextListedTabIds.add(tab.tabId)
      }
    } else {
      this.windowsWithTabs.delete(windowId)
    }
    if (graph.leaves.length > 0) {
      this.windowsWithLeaves.add(windowId)
    } else {
      this.windowsWithLeaves.delete(windowId)
    }

    this.updateListedTabs(contribution, nextListedTabIds)
  }

  dropWindow(windowId: number): boolean {
    const contribution = this.byWindow.get(windowId)
    if (!contribution) {
      return false
    }
    this.byWindow.delete(windowId)
    this.windowsWithTabs.delete(windowId)
    this.windowsWithLeaves.delete(windowId)
    for (const key of contribution.mountedByKey.keys()) {
      this.removeMountedEntry(key, windowId)
    }
    for (const tabId of contribution.listedTabIds) {
      this.decrementTabListCount(tabId)
    }
    return true
  }

  clear(): void {
    for (const key of this.mergedMountedMap.keys()) {
      this.changedMountedKeys.add(key)
    }
    this.byWindow.clear()
    this.primaryByKey.clear()
    this.overflowByKey.clear()
    this.mergedMountedMap.clear()
    this.tabListCountByTabId.clear()
    this.windowsWithTabs.clear()
    this.windowsWithLeaves.clear()
  }

  listsTab(tabId: string): boolean {
    return (this.tabListCountByTabId.get(tabId) ?? 0) > 0
  }

  mergedTabs(): RuntimeSyncedTab[] {
    if (this.windowsWithTabs.size === 0) {
      return EMPTY_TABS
    }
    if (this.windowsWithTabs.size === 1) {
      const onlyId = this.windowsWithTabs.values().next().value!
      return this.byWindow.get(onlyId)?.tabs ?? EMPTY_TABS
    }
    const byTabId = new Map<string, RuntimeSyncedTab>()
    for (const windowId of this.windowsWithTabs) {
      const contribution = this.byWindow.get(windowId)
      if (!contribution) {
        continue
      }
      for (const tab of contribution.tabs) {
        byTabId.set(tab.tabId, tab)
      }
    }
    return [...byTabId.values()]
  }

  mergedLeaves(): RuntimeSyncedLeaf[] {
    if (this.windowsWithLeaves.size === 0) {
      return EMPTY_LEAVES
    }
    if (this.windowsWithLeaves.size === 1) {
      const onlyId = this.windowsWithLeaves.values().next().value!
      return this.byWindow.get(onlyId)?.leaves ?? EMPTY_LEAVES
    }
    const byLeafKey = new Map<string, RuntimeSyncedLeaf>()
    for (const windowId of this.windowsWithLeaves) {
      const contribution = this.byWindow.get(windowId)
      if (!contribution) {
        continue
      }
      for (const leaf of contribution.leaves) {
        byLeafKey.set(`${leaf.tabId}::${leaf.leafId}`, leaf)
      }
    }
    return [...byLeafKey.values()]
  }

  private setMergedMounted(key: string, leaf: RuntimeMountedLeaf): void {
    if (this.mergedMountedMap.get(key) !== leaf) {
      this.mergedMountedMap.set(key, leaf)
      this.changedMountedKeys.add(key)
    }
  }

  private deleteMergedMounted(key: string): void {
    if (this.mergedMountedMap.delete(key)) {
      this.changedMountedKeys.add(key)
    }
  }

  private upsertMountedEntry(key: string, entry: MountedEntry): void {
    const primary = this.primaryByKey.get(key)
    if (!primary) {
      this.primaryByKey.set(key, entry)
      this.setMergedMounted(key, entry.leaf)
      return
    }
    if (primary.windowId === entry.windowId) {
      const overflow = this.overflowByKey.get(key)
      if (!overflow || overflow.size === 0) {
        this.primaryByKey.set(key, entry)
        this.setMergedMounted(key, entry.leaf)
        return
      }
      // Re-evaluate against competing windows in case this window transitioned from active to parked.
      let best = entry
      for (const candidate of overflow.values()) {
        if (outranks(candidate, best)) {
          best = candidate
        }
      }
      if (best === entry) {
        this.primaryByKey.set(key, entry)
        this.setMergedMounted(key, entry.leaf)
      } else {
        overflow.delete(best.windowId)
        overflow.set(entry.windowId, entry)
        this.primaryByKey.set(key, best)
        this.setMergedMounted(key, best.leaf)
      }
      return
    }
    let overflow = this.overflowByKey.get(key)
    if (!overflow) {
      overflow = new Map()
      this.overflowByKey.set(key, overflow)
    }
    if (outranks(entry, primary)) {
      overflow.delete(entry.windowId)
      overflow.set(primary.windowId, primary)
      this.primaryByKey.set(key, entry)
      this.setMergedMounted(key, entry.leaf)
    } else {
      overflow.set(entry.windowId, entry)
    }
  }

  private removeMountedEntry(key: string, windowId: number): void {
    const primary = this.primaryByKey.get(key)
    if (!primary) {
      return
    }
    const overflow = this.overflowByKey.get(key)
    if (primary.windowId !== windowId) {
      overflow?.delete(windowId)
      if (overflow && overflow.size === 0) {
        this.overflowByKey.delete(key)
      }
      return
    }
    if (!overflow || overflow.size === 0) {
      this.primaryByKey.delete(key)
      this.deleteMergedMounted(key)
      return
    }
    let best: MountedEntry | undefined
    for (const candidate of overflow.values()) {
      if (!best || outranks(candidate, best)) {
        best = candidate
      }
    }
    if (!best) {
      this.primaryByKey.delete(key)
      this.deleteMergedMounted(key)
      this.overflowByKey.delete(key)
      return
    }
    overflow.delete(best.windowId)
    if (overflow.size === 0) {
      this.overflowByKey.delete(key)
    }
    this.primaryByKey.set(key, best)
    this.setMergedMounted(key, best.leaf)
  }

  private updateListedTabs(contribution: WindowContribution, nextListedTabIds: Set<string>): void {
    for (const tabId of nextListedTabIds) {
      if (!contribution.listedTabIds.has(tabId)) {
        this.tabListCountByTabId.set(tabId, (this.tabListCountByTabId.get(tabId) ?? 0) + 1)
      }
    }
    for (const tabId of contribution.listedTabIds) {
      if (!nextListedTabIds.has(tabId)) {
        this.decrementTabListCount(tabId)
      }
    }
    contribution.listedTabIds = nextListedTabIds
  }

  private decrementTabListCount(tabId: string): void {
    const next = (this.tabListCountByTabId.get(tabId) ?? 0) - 1
    if (next <= 0) {
      this.tabListCountByTabId.delete(tabId)
    } else {
      this.tabListCountByTabId.set(tabId, next)
    }
  }
}
