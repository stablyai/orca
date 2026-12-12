import type { AppState } from '../types'
import { readRecordChanges } from '../record-transitions/keyed-record-change-reads'
import { changedRecordKeys } from './keyed-entity-store'
import { bindAppLiveTabTitleStore, liveTabTitleStoreFor } from './live-tab-title-store'
import {
  bindAppTerminalInputActivityStore,
  terminalInputActivityStoreFor
} from './terminal-input-activity-store'

const KEYED_SYNC_KEYS = [
  'runtimePaneTitlesByTabId',
  'tabsByWorktree',
  'unifiedTabsByWorktree',
  'lastTerminalInputAtByPaneKey'
] as const

type KeyedSyncKey = (typeof KEYED_SYNC_KEYS)[number]
type KeyedSyncListener = (state: Partial<AppState>, previous: Partial<AppState>) => void

type SubscribableStore = {
  getState: () => Partial<AppState>
  subscribe: (listener: KeyedSyncListener) => () => void
  subscribeKeys?: (keys: readonly KeyedSyncKey[], listener: KeyedSyncListener) => () => void
}

const syncedStoreOwners = new WeakSet<object>()

/**
 * Installs one store-level observer per store instance (idempotent across slices) so external
 * Zustand writes (tab close, worktree purge, sleep, hydration, layout frames, tests) clear or
 * refresh keyed live overrides without leaking retired keys.
 */
export function ensureKeyedStoreSync(store: SubscribableStore): void {
  const key = store.getState
  if (syncedStoreOwners.has(key)) {
    return
  }
  syncedStoreOwners.add(key)
  const titles = liveTabTitleStoreFor(store)
  const inputActivity = terminalInputActivityStoreFor(store)
  const onStateChange: KeyedSyncListener = (next, previous) => {
    if (
      next.runtimePaneTitlesByTabId !== previous.runtimePaneTitlesByTabId ||
      next.tabsByWorktree !== previous.tabsByWorktree ||
      next.unifiedTabsByWorktree !== previous.unifiedTabsByWorktree
    ) {
      if (
        previous.runtimePaneTitlesByTabId &&
        next.runtimePaneTitlesByTabId &&
        previous.tabsByWorktree &&
        next.tabsByWorktree &&
        previous.unifiedTabsByWorktree &&
        next.unifiedTabsByWorktree
      ) {
        titles.syncFromStateTransition(
          {
            runtimePaneTitlesByTabId: previous.runtimePaneTitlesByTabId,
            tabsByWorktree: previous.tabsByWorktree,
            unifiedTabsByWorktree: previous.unifiedTabsByWorktree
          },
          {
            runtimePaneTitlesByTabId: next.runtimePaneTitlesByTabId,
            tabsByWorktree: next.tabsByWorktree,
            unifiedTabsByWorktree: next.unifiedTabsByWorktree
          }
        )
      }
      // Also retire input-activity overrides for any closed terminal tab.
      if (
        inputActivity.size > 0 &&
        previous.tabsByWorktree &&
        next.tabsByWorktree &&
        next.tabsByWorktree !== previous.tabsByWorktree
      ) {
        const removedPrefixes = collectRemovedTabPrefixes(
          previous.tabsByWorktree,
          next.tabsByWorktree
        )
        if (removedPrefixes.length > 0) {
          const staleInputKeys: string[] = []
          for (const paneKey of inputActivity.keys()) {
            if (removedPrefixes.some((prefix) => paneKey.startsWith(prefix))) {
              staleInputKeys.push(paneKey)
            }
          }
          if (staleInputKeys.length > 0) {
            inputActivity.deleteKeys(staleInputKeys)
          }
        }
      }
    }
    if (
      inputActivity.size > 0 &&
      previous.lastTerminalInputAtByPaneKey &&
      next.lastTerminalInputAtByPaneKey &&
      next.lastTerminalInputAtByPaneKey !== previous.lastTerminalInputAtByPaneKey
    ) {
      const toDelete = changedRecordKeys(
        previous.lastTerminalInputAtByPaneKey,
        next.lastTerminalInputAtByPaneKey
      ).filter(
        (paneKey) =>
          !Object.hasOwn(next.lastTerminalInputAtByPaneKey!, paneKey) ||
          next.lastTerminalInputAtByPaneKey![paneKey] !==
            previous.lastTerminalInputAtByPaneKey![paneKey]
      )
      if (toDelete.length > 0) {
        inputActivity.deleteKeys(toDelete)
      }
    }
  }
  if (typeof store.subscribeKeys === 'function') {
    store.subscribeKeys(KEYED_SYNC_KEYS, onStateChange)
  } else {
    store.subscribe(onStateChange)
  }
}

function collectRemovedTabPrefixes(
  previous: AppState['tabsByWorktree'],
  next: AppState['tabsByWorktree']
): string[] {
  const changes = readRecordChanges(next, previous)
  const prefixes: string[] = []
  if (changes?.kind === 'addressed') {
    const surviving = new Set<string>()
    for (const worktreeId of changes.keys) {
      for (const tab of next[worktreeId] ?? []) {
        surviving.add(tab.id)
      }
    }
    for (const worktreeId of changes.keys) {
      for (const tab of previous[worktreeId] ?? []) {
        if (!surviving.has(tab.id)) {
          prefixes.push(`${tab.id}:`)
        }
      }
    }
    return prefixes
  }
  const surviving = new Set<string>()
  for (const tabs of Object.values(next)) {
    for (const tab of tabs) {
      surviving.add(tab.id)
    }
  }
  for (const tabs of Object.values(previous)) {
    for (const tab of tabs) {
      if (!surviving.has(tab.id)) {
        prefixes.push(`${tab.id}:`)
      }
    }
  }
  return prefixes
}

export function bindAppKeyedStores(store: SubscribableStore): void {
  bindAppLiveTabTitleStore(store)
  bindAppTerminalInputActivityStore(store)
  ensureKeyedStoreSync(store)
}
