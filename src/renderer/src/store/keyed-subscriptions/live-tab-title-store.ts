import { KeyedEntityStore } from './keyed-entity-store'
import { syncLiveTabTitlesFromStateTransition } from './live-tab-title-sync'
import type { AppState } from '../types'

type StoreKeySource = { getState?: unknown }

export function samePaneTitleRecord(
  a: Readonly<Record<number, string>> | undefined,
  b: Readonly<Record<number, string>> | undefined
): boolean {
  if (a === b) {
    return true
  }
  if (!a || !b) {
    return false
  }
  const keysA = Object.keys(a)
  const keysB = Object.keys(b)
  if (keysA.length !== keysB.length) {
    return false
  }
  for (const key of keysA) {
    const numKey = Number(key)
    if (!Object.hasOwn(b, key) || a[numKey] !== b[numKey]) {
      return false
    }
  }
  return true
}

export class LiveTabTitleStore {
  readonly paneTitles = new KeyedEntityStore<Readonly<Record<number, string>>>()
  readonly terminalTitles = new KeyedEntityStore<string>()
  readonly tabLabels = new KeyedEntityStore<string>()
  readonly worktreeVersions = new KeyedEntityStore<number>()
  private readonly anyListeners = new Set<(changedTabIds: ReadonlySet<string> | null) => void>()
  private version = 0
  private cachedPaneTitlesBase: AppState['runtimePaneTitlesByTabId'] | null = null
  private cachedPaneTitlesVersion = -1
  private cachedPaneTitlesRecord: AppState['runtimePaneTitlesByTabId'] | null = null

  getVersion(): number {
    return this.version
  }

  anyListenerCount(): number {
    return this.anyListeners.size
  }

  subscribeAny(listener: (changedTabIds: ReadonlySet<string> | null) => void): () => void {
    this.anyListeners.add(listener)
    return () => {
      this.anyListeners.delete(listener)
    }
  }

  applyUpdates(args: {
    paneTitles?: Iterable<readonly [string, Readonly<Record<number, string>> | undefined]>
    terminalTitles?: Iterable<readonly [string, string | undefined]>
    tabLabels?: Iterable<readonly [string, string | undefined]>
    worktreeIds?: Iterable<string>
  }): Set<string> {
    const changedTabs = new Set<string>()
    if (args.paneTitles) {
      for (const tabId of this.paneTitles.applyBatch(args.paneTitles, samePaneTitleRecord)) {
        changedTabs.add(tabId)
      }
    }
    if (args.terminalTitles) {
      for (const tabId of this.terminalTitles.applyBatch(args.terminalTitles)) {
        changedTabs.add(tabId)
      }
    }
    if (args.tabLabels) {
      for (const tabId of this.tabLabels.applyBatch(args.tabLabels)) {
        changedTabs.add(tabId)
      }
    }
    if (changedTabs.size > 0) {
      this.version += 1
      if (args.worktreeIds) {
        const worktreeBumps: [string, number][] = []
        for (const worktreeId of args.worktreeIds) {
          worktreeBumps.push([worktreeId, (this.worktreeVersions.get(worktreeId) ?? 0) + 1])
        }
        if (worktreeBumps.length > 0) {
          this.worktreeVersions.applyBatch(worktreeBumps)
        }
      }
      this.emitAny(changedTabs)
    }
    return changedTabs
  }

  readPaneTitlesRecord(
    baseline: AppState['runtimePaneTitlesByTabId']
  ): AppState['runtimePaneTitlesByTabId'] {
    if (this.paneTitles.size === 0) {
      return baseline
    }
    const currentVersion = this.paneTitles.getVersion()
    if (
      this.cachedPaneTitlesBase === baseline &&
      this.cachedPaneTitlesVersion === currentVersion &&
      this.cachedPaneTitlesRecord !== null
    ) {
      return this.cachedPaneTitlesRecord
    }
    const merged: Record<string, Record<number, string>> = { ...baseline }
    for (const [tabId, titles] of this.paneTitles.entries()) {
      merged[tabId] = titles as Record<number, string>
    }
    this.cachedPaneTitlesBase = baseline
    this.cachedPaneTitlesVersion = currentVersion
    this.cachedPaneTitlesRecord = merged
    return merged
  }

  syncFromStateTransition(
    previous: Pick<
      AppState,
      'runtimePaneTitlesByTabId' | 'tabsByWorktree' | 'unifiedTabsByWorktree'
    >,
    next: Pick<AppState, 'runtimePaneTitlesByTabId' | 'tabsByWorktree' | 'unifiedTabsByWorktree'>
  ): void {
    syncLiveTabTitlesFromStateTransition(this, previous, next)
  }

  finishStateTransitionSync(args: {
    paneDeletes: [string, undefined][]
    paneNotifyOnly: ReadonlySet<string>
    paneWholesale: boolean
    terminalDeletes: [string, undefined][]
    terminalNotifyOnly: ReadonlySet<string>
    terminalWholesale: boolean
    labelDeletes: [string, undefined][]
    labelNotifyOnly: ReadonlySet<string>
    labelWholesale: boolean
    affectedWorktrees: ReadonlySet<string>
  }): void {
    const changedTabs = new Set<string>()
    if (
      args.paneDeletes.length > 0 ||
      args.terminalDeletes.length > 0 ||
      args.labelDeletes.length > 0
    ) {
      for (const id of this.applyUpdates({
        paneTitles: args.paneDeletes.length > 0 ? args.paneDeletes : undefined,
        terminalTitles: args.terminalDeletes.length > 0 ? args.terminalDeletes : undefined,
        tabLabels: args.labelDeletes.length > 0 ? args.labelDeletes : undefined,
        worktreeIds: args.affectedWorktrees.size > 0 ? args.affectedWorktrees : undefined
      })) {
        changedTabs.add(id)
      }
    }
    if (args.paneWholesale || args.paneNotifyOnly.size > 0) {
      this.paneTitles.notifyKeys(args.paneNotifyOnly, args.paneWholesale)
      args.paneNotifyOnly.forEach((id) => changedTabs.add(id))
    }
    if (args.terminalWholesale || args.terminalNotifyOnly.size > 0) {
      this.terminalTitles.notifyKeys(args.terminalNotifyOnly, args.terminalWholesale)
      args.terminalNotifyOnly.forEach((id) => changedTabs.add(id))
    }
    if (args.labelWholesale || args.labelNotifyOnly.size > 0) {
      this.tabLabels.notifyKeys(args.labelNotifyOnly, args.labelWholesale)
      args.labelNotifyOnly.forEach((id) => changedTabs.add(id))
    }
    if (args.paneWholesale || args.terminalWholesale || args.labelWholesale) {
      this.version += 1
      this.emitAny(null)
    } else if (
      changedTabs.size > 0 &&
      args.paneDeletes.length === 0 &&
      args.terminalDeletes.length === 0 &&
      args.labelDeletes.length === 0
    ) {
      this.version += 1
      this.emitAny(changedTabs)
    }
  }

  private emitAny(changedTabIds: ReadonlySet<string> | null): void {
    for (const listener of Array.from(this.anyListeners)) {
      if (this.anyListeners.has(listener)) {
        try {
          listener(changedTabIds)
        } catch (error) {
          console.error('Live tab title observer failed', error)
        }
      }
    }
  }
}

const storesByOwner = new WeakMap<object, LiveTabTitleStore>()
let boundAppStore: StoreKeySource | null = null

function ownerKey(store: StoreKeySource): object {
  return typeof store.getState === 'function' ? store.getState : store
}

export function bindAppLiveTabTitleStore(store: StoreKeySource): void {
  boundAppStore = store
}

export function liveTabTitleStoreFor(store: StoreKeySource): LiveTabTitleStore {
  const key = ownerKey(store)
  let keyed = storesByOwner.get(key)
  if (!keyed) {
    keyed = new LiveTabTitleStore()
    storesByOwner.set(key, keyed)
  }
  return keyed
}

export function getAppLiveTabTitleStore(): LiveTabTitleStore | null {
  return boundAppStore ? liveTabTitleStoreFor(boundAppStore) : null
}

export function readLiveRuntimePaneTitles(
  runtimePaneTitlesByTabId: AppState['runtimePaneTitlesByTabId'] | undefined,
  tabId: string,
  store: StoreKeySource | null = boundAppStore
): Record<number, string> | undefined {
  const live = store ? liveTabTitleStoreFor(store).paneTitles.get(tabId) : undefined
  if (live !== undefined) {
    return live as Record<number, string>
  }
  return runtimePaneTitlesByTabId?.[tabId]
}

export function readLiveRuntimePaneTitle(
  runtimePaneTitlesByTabId: AppState['runtimePaneTitlesByTabId'] | undefined,
  tabId: string,
  paneId: number,
  store: StoreKeySource | null = boundAppStore
): string | undefined {
  return readLiveRuntimePaneTitles(runtimePaneTitlesByTabId, tabId, store)?.[paneId]
}

export function readLiveRuntimePaneTitlesRecord(
  runtimePaneTitlesByTabId: AppState['runtimePaneTitlesByTabId'],
  store: StoreKeySource | null = boundAppStore
): AppState['runtimePaneTitlesByTabId'] {
  return store
    ? liveTabTitleStoreFor(store).readPaneTitlesRecord(runtimePaneTitlesByTabId)
    : runtimePaneTitlesByTabId
}

export function readLiveTerminalTabTitle(
  tabId: string,
  baselineTitle: string,
  store: StoreKeySource | null = boundAppStore
): string {
  const live = store ? liveTabTitleStoreFor(store).terminalTitles.get(tabId) : undefined
  return live ?? baselineTitle
}

export function readLiveTabLabel(
  tabId: string,
  baselineLabel: string,
  store: StoreKeySource | null = boundAppStore
): string {
  const live = store ? liveTabTitleStoreFor(store).tabLabels.get(tabId) : undefined
  return live ?? baselineLabel
}
