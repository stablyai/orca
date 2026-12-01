import { changedRecordKeys, KeyedEntityStore } from './keyed-entity-store'
import {
  paneKeyTabId,
  samePaneForegroundAgentEntry,
  samePaneForegroundAgentIdentity
} from './pane-foreground-agent-equality'
import type { PaneForegroundAgentEntry } from '../slices/agent-status/pane-authority/pane-foreground-agent'

export { samePaneForegroundAgentEntry, samePaneForegroundAgentIdentity }

type StoreKeySource = { getState?: unknown }

/**
 * Per-pane foreground agent store: routing confirmation and shell-foreground toggles notify only
 * subscribers keyed to that pane/tab instead of broadcasting to every global store subscriber.
 * Stores `null` as an explicit clear tombstone when a baseline Zustand entry exists.
 */
export class PaneForegroundAgentStore {
  readonly entries = new KeyedEntityStore<PaneForegroundAgentEntry | null>()
  readonly tabVersions = new KeyedEntityStore<number>()
  private readonly overridesByTabId = new Map<
    string,
    Map<string, PaneForegroundAgentEntry | null>
  >()
  private tabVersionSeq = 0
  private tabVersionWholesale = 0
  private cachedBase: Record<string, PaneForegroundAgentEntry> | null = null
  private cachedVersion = -1
  private cachedRecord: Record<string, PaneForegroundAgentEntry> | null = null

  getVersion(): number {
    return this.entries.getVersion()
  }

  getTabVersion(tabId: string): number {
    return this.tabVersions.get(tabId) ?? this.tabVersionWholesale
  }

  subscribeTabVersion(tabId: string, listener: () => void): () => void {
    const unsubscribe = this.tabVersions.subscribeKey(tabId, listener)
    return () => {
      unsubscribe()
      if (this.tabVersions.keyListenerCount(tabId) === 0 && !this.overridesByTabId.has(tabId)) {
        this.tabVersions.delete(tabId)
      }
    }
  }

  private updateTabVersions(tabIds: Iterable<string>): void {
    const updates: [string, number | undefined][] = []
    for (const tabId of tabIds) {
      if (this.overridesByTabId.has(tabId) || this.tabVersions.keyListenerCount(tabId) > 0) {
        updates.push([tabId, ++this.tabVersionSeq])
      } else if (this.tabVersions.has(tabId)) {
        updates.push([tabId, undefined])
      }
    }
    if (updates.length > 0) {
      this.tabVersions.applyBatch(updates)
    }
  }

  read(
    baseline: Record<string, PaneForegroundAgentEntry> | undefined,
    paneKey: string
  ): PaneForegroundAgentEntry | undefined {
    if (this.entries.has(paneKey)) {
      return this.entries.get(paneKey) ?? undefined
    }
    return baseline?.[paneKey]
  }

  readRecord(
    baseline: Record<string, PaneForegroundAgentEntry>
  ): Record<string, PaneForegroundAgentEntry> {
    if (this.entries.size === 0) {
      return baseline
    }
    const version = this.entries.getVersion()
    if (this.cachedBase === baseline && this.cachedVersion === version && this.cachedRecord) {
      return this.cachedRecord
    }
    const merged: Record<string, PaneForegroundAgentEntry> = { ...baseline }
    for (const [paneKey, entry] of this.entries.entries()) {
      if (entry === null) {
        delete merged[paneKey]
      } else {
        merged[paneKey] = entry
      }
    }
    this.cachedBase = baseline
    this.cachedVersion = version
    this.cachedRecord = merged
    return merged
  }

  readTabOverrides(
    tabId: string
  ): ReadonlyMap<string, PaneForegroundAgentEntry | null> | undefined {
    return this.overridesByTabId.get(tabId)
  }

  private setTabOverride(
    tabId: string,
    paneKey: string,
    entry: PaneForegroundAgentEntry | null | undefined
  ): void {
    if (entry === undefined) {
      const bucket = this.overridesByTabId.get(tabId)
      bucket?.delete(paneKey)
      if (bucket?.size === 0) {
        this.overridesByTabId.delete(tabId)
      }
      return
    }
    let bucket = this.overridesByTabId.get(tabId)
    if (!bucket) {
      bucket = new Map()
      this.overridesByTabId.set(tabId, bucket)
    }
    bucket.set(paneKey, entry)
  }

  setEntry(
    paneKey: string,
    entry: PaneForegroundAgentEntry,
    baseline: Record<string, PaneForegroundAgentEntry>
  ): boolean {
    const current = this.read(baseline, paneKey)
    if (samePaneForegroundAgentEntry(current, entry)) {
      return false
    }
    const tabId = paneKeyTabId(paneKey)
    if (tabId) {
      this.setTabOverride(tabId, paneKey, entry)
    }
    this.entries.set(paneKey, entry, samePaneForegroundAgentEntry)
    if (tabId) {
      this.updateTabVersions([tabId])
    }
    return true
  }

  clearEntries(
    paneKeys: readonly string[],
    baseline: Record<string, PaneForegroundAgentEntry>
  ): Set<string> {
    const batch: [string, PaneForegroundAgentEntry | null | undefined][] = []
    const touchedTabs = new Set<string>()
    for (const paneKey of paneKeys) {
      const hasBaseline = Object.hasOwn(baseline, paneKey)
      const hasOverride = this.entries.has(paneKey)
      if (!hasBaseline && !hasOverride) {
        continue
      }
      const current = this.read(baseline, paneKey)
      if (current === undefined && !hasOverride) {
        continue
      }
      const nextValue = hasBaseline ? null : undefined
      batch.push([paneKey, nextValue])
      const tabId = paneKeyTabId(paneKey)
      if (tabId) {
        touchedTabs.add(tabId)
        this.setTabOverride(tabId, paneKey, nextValue)
      }
    }
    const changed = this.entries.applyBatch(batch, samePaneForegroundAgentEntry)
    if (changed.size > 0 && touchedTabs.size > 0) {
      this.updateTabVersions(touchedTabs)
    }
    return changed
  }

  clearByTabPrefixes(
    prefixes: readonly string[],
    baseline: Record<string, PaneForegroundAgentEntry>
  ): Set<string> {
    if (prefixes.length === 0) {
      return new Set()
    }
    const matching = new Set<string>()
    for (const prefix of prefixes) {
      const tabId = prefix.endsWith(':') ? prefix.slice(0, -1) : prefix
      const bucket = this.overridesByTabId.get(tabId)
      if (bucket) {
        for (const paneKey of bucket.keys()) {
          matching.add(paneKey)
        }
      }
    }
    for (const paneKey in baseline) {
      if (
        Object.hasOwn(baseline, paneKey) &&
        prefixes.some((prefix) => paneKey.startsWith(prefix))
      ) {
        matching.add(paneKey)
      }
    }
    return this.clearEntries(Array.from(matching), baseline)
  }

  moveKeys(
    moves: ReadonlyMap<string, string>,
    baseline: Record<string, PaneForegroundAgentEntry>
  ): void {
    if (moves.size === 0) {
      return
    }
    const batch: [string, PaneForegroundAgentEntry | null | undefined][] = []
    const touchedTabs = new Set<string>()
    for (const [fromKey, toKey] of moves) {
      if (fromKey === toKey) {
        continue
      }
      if (!this.entries.has(fromKey)) {
        continue
      }
      const value = this.entries.get(fromKey)!
      batch.push([fromKey, Object.hasOwn(baseline, fromKey) ? null : undefined])
      batch.push([toKey, value])
      const fromTab = paneKeyTabId(fromKey)
      const toTab = paneKeyTabId(toKey)
      if (fromTab) {
        touchedTabs.add(fromTab)
        this.setTabOverride(fromTab, fromKey, Object.hasOwn(baseline, fromKey) ? null : undefined)
      }
      if (toTab) {
        touchedTabs.add(toTab)
        this.setTabOverride(toTab, toKey, value)
      }
    }
    const changed = this.entries.applyBatch(batch, samePaneForegroundAgentEntry)
    if (changed.size > 0 && touchedTabs.size > 0) {
      this.updateTabVersions(touchedTabs)
    }
  }

  syncFromStateTransition(
    previous: Record<string, PaneForegroundAgentEntry>,
    next: Record<string, PaneForegroundAgentEntry>
  ): void {
    if (next === previous) {
      return
    }
    const deletes: [string, undefined][] = []
    const notifyOnly = new Set<string>()
    const touchedTabs = new Set<string>()
    for (const paneKey of changedRecordKeys(previous, next)) {
      if (this.entries.has(paneKey)) {
        deletes.push([paneKey, undefined])
      } else if (next[paneKey] !== previous[paneKey]) {
        notifyOnly.add(paneKey)
        const tabId = paneKeyTabId(paneKey)
        if (tabId) {
          touchedTabs.add(tabId)
        }
      }
    }
    for (const [paneKey] of deletes) {
      const tabId = paneKeyTabId(paneKey)
      if (tabId) {
        touchedTabs.add(tabId)
        this.setTabOverride(tabId, paneKey, undefined)
      }
    }
    if (deletes.length > 0) {
      this.entries.applyBatch(deletes)
    }
    if (notifyOnly.size > 0) {
      this.entries.notifyKeys(notifyOnly)
    }
    if (touchedTabs.size > 0) {
      this.updateTabVersions(touchedTabs)
    }
  }
}

const storesByOwner = new WeakMap<object, PaneForegroundAgentStore>()
let boundAppStore: StoreKeySource | null = null

function ownerKey(store: StoreKeySource): object {
  return typeof store.getState === 'function' ? store.getState : store
}

export function bindAppPaneForegroundAgentStore(store: StoreKeySource): void {
  boundAppStore = store
}

export function paneForegroundAgentStoreFor(store: StoreKeySource): PaneForegroundAgentStore {
  const key = ownerKey(store)
  let keyed = storesByOwner.get(key)
  if (!keyed) {
    keyed = new PaneForegroundAgentStore()
    storesByOwner.set(key, keyed)
  }
  return keyed
}

export function getAppPaneForegroundAgentStore(): PaneForegroundAgentStore | null {
  return boundAppStore ? paneForegroundAgentStoreFor(boundAppStore) : null
}

export function readLivePaneForegroundAgent(
  baseline: Record<string, PaneForegroundAgentEntry> | undefined,
  paneKey: string,
  store: StoreKeySource | null = boundAppStore
): PaneForegroundAgentEntry | undefined {
  return store ? paneForegroundAgentStoreFor(store).read(baseline, paneKey) : baseline?.[paneKey]
}

export function readLivePaneForegroundAgentRecord(
  baseline: Record<string, PaneForegroundAgentEntry>,
  store: StoreKeySource | null = boundAppStore
): Record<string, PaneForegroundAgentEntry> {
  return store ? paneForegroundAgentStoreFor(store).readRecord(baseline) : baseline
}

export function withLivePaneForegroundAgents<
  T extends { paneForegroundAgentByPaneKey: Record<string, PaneForegroundAgentEntry> }
>(state: T, store: StoreKeySource | null = boundAppStore): T {
  const live = readLivePaneForegroundAgentRecord(state.paneForegroundAgentByPaneKey, store)
  return live === state.paneForegroundAgentByPaneKey
    ? state
    : { ...state, paneForegroundAgentByPaneKey: live }
}
