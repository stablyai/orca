import { readRecordChanges } from '@/store/record-transitions/keyed-record-change-reads'
import { isIndexKey } from '@/store/record-transitions/keyed-record-index-keys'

const EMPTY_KEYS: readonly string[] = []
const EMPTY_STRING_SET: ReadonlySet<string> = new Set()
const EMPTY_RECORD: Readonly<Record<string, never>> = {}

export type PaneRecordTabIndex<T> = {
  /** Updates from the last seen record to `record`, returning touched tab IDs or null on full resync. */
  sync(record: Readonly<Record<string, T>> | undefined): ReadonlySet<string> | null
  hasTab(record: Readonly<Record<string, T>> | undefined, tabId: string): boolean
  keysForTab(record: Readonly<Record<string, T>> | undefined, tabId: string): Iterable<string>
  tabIds(record: Readonly<Record<string, T>> | undefined): Iterable<string>
  clear(): void
}

/** Incremental per-tab index over a pane-keyed record, preserving Object.values() tie-break order. */
export function createPaneRecordTabIndex<T>(
  tabIdOf: (paneKey: string, value: T) => string | null,
  equalValue?: (left: T, right: T) => boolean
): PaneRecordTabIndex<T> {
  // WeakRef ensures module-shared indexes never retain superseded store snapshots after tabs close.
  let sourceRef: WeakRef<Readonly<Record<string, T>>> | null = null
  let currentToken: object | null = null
  let generation = 0
  const keysByTabId = new Map<string, Set<string>>()
  const orderedKeysByTabId = new Map<string, readonly string[]>()
  const tabIdByKey = new Map<string, string>()
  const rankByKey = new Map<string, number>()
  let nextRank = 0

  const resetMaps = (): void => {
    keysByTabId.clear()
    orderedKeysByTabId.clear()
    tabIdByKey.clear()
    rankByKey.clear()
    nextRank = 0
  }

  const cleanupRegistry =
    typeof FinalizationRegistry === 'function'
      ? new FinalizationRegistry<number>((tokenGeneration) => {
          if (tokenGeneration === generation) {
            sourceRef = null
            currentToken = null
            resetMaps()
          }
        })
      : null

  const bindSource = (record: Readonly<Record<string, T>>): void => {
    if (cleanupRegistry && currentToken) {
      cleanupRegistry.unregister(currentToken)
      currentToken = null
    }
    generation += 1
    sourceRef = new WeakRef(record)
    if (cleanupRegistry && record !== EMPTY_RECORD) {
      const token = {}
      currentToken = token
      cleanupRegistry.register(record, generation, token)
    }
  }

  const compareKeys = (a: string, b: string): number => {
    const ai = isIndexKey(a)
    const bi = isIndexKey(b)
    if (ai || bi) {
      return ai && bi ? Number(a) - Number(b) : ai ? -1 : 1
    }
    return rankByKey.get(a)! - rankByKey.get(b)!
  }

  const detachKey = (key: string): string | null => {
    const prevTab = tabIdByKey.get(key)
    if (!prevTab) {
      return null
    }
    tabIdByKey.delete(key)
    orderedKeysByTabId.delete(prevTab)
    const bucket = keysByTabId.get(prevTab)
    if (bucket) {
      bucket.delete(key)
      if (bucket.size === 0) {
        keysByTabId.delete(prevTab)
      }
    }
    return prevTab
  }

  const attachKey = (key: string, tabId: string): void => {
    tabIdByKey.set(key, tabId)
    orderedKeysByTabId.delete(tabId)
    let bucket = keysByTabId.get(tabId)
    if (!bucket) {
      bucket = new Set()
      keysByTabId.set(tabId, bucket)
    }
    bucket.add(key)
  }

  const sync = (record: Readonly<Record<string, T>> | undefined): ReadonlySet<string> | null => {
    const current: Readonly<Record<string, T>> = record ?? EMPTY_RECORD
    const source = sourceRef?.deref() ?? null
    if (source === current) {
      return EMPTY_STRING_SET
    }
    if (source !== null) {
      const changes = readRecordChanges(current, source)
      if (changes?.kind === 'addressed') {
        const changedTabs = new Set<string>()
        const addedSet = changes.added.length > 0 ? new Set(changes.added) : null
        for (const key of changes.deleted) {
          rankByKey.delete(key)
          const oldTab = detachKey(key)
          if (oldTab) {
            changedTabs.add(oldTab)
          }
        }
        for (const key of changes.added) {
          rankByKey.set(key, nextRank++)
          const value = current[key]
          const nextTab = value !== undefined ? tabIdOf(key, value) : null
          if (nextTab) {
            attachKey(key, nextTab)
            changedTabs.add(nextTab)
          }
        }
        for (const key of changes.keys) {
          if (changes.deleted.has(key) || addedSet?.has(key)) {
            continue
          }
          const prevValue = source[key]
          const value = current[key]
          if (prevValue !== undefined && value !== undefined && equalValue?.(prevValue, value)) {
            continue
          }
          const oldTab = tabIdByKey.get(key) ?? null
          const nextTab = value !== undefined ? tabIdOf(key, value) : null
          if (oldTab !== nextTab) {
            if (oldTab) {
              detachKey(key)
            }
            if (nextTab) {
              attachKey(key, nextTab)
            }
          }
          if (oldTab) {
            changedTabs.add(oldTab)
          }
          if (nextTab) {
            changedTabs.add(nextTab)
          }
        }
        bindSource(current)
        return changedTabs
      }
    }
    resetMaps()
    for (const [key, value] of Object.entries(current)) {
      rankByKey.set(key, nextRank++)
      const tabId = value !== undefined ? tabIdOf(key, value) : null
      if (tabId) {
        attachKey(key, tabId)
      }
    }
    bindSource(current)
    return null
  }

  return {
    sync,
    hasTab(record, tabId) {
      sync(record)
      return keysByTabId.has(tabId)
    },
    keysForTab(record, tabId) {
      sync(record)
      const bucket = keysByTabId.get(tabId)
      if (!bucket || bucket.size === 0) {
        return EMPTY_KEYS
      }
      if (bucket.size === 1) {
        return bucket
      }
      let ordered = orderedKeysByTabId.get(tabId)
      if (!ordered) {
        ordered = [...bucket].sort(compareKeys)
        orderedKeysByTabId.set(tabId, ordered)
      }
      return ordered
    },
    tabIds(record) {
      sync(record)
      return keysByTabId.keys()
    },
    clear() {
      if (cleanupRegistry && currentToken) {
        cleanupRegistry.unregister(currentToken)
        currentToken = null
      }
      generation += 1
      sourceRef = null
      resetMaps()
    }
  }
}
