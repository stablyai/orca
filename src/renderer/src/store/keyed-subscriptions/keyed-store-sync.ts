import type { AppState } from '../types'
import { readRecordChanges } from '../record-transitions/keyed-record-change-reads'
import { bindAppLiveTabTitleStore, liveTabTitleStoreFor } from './live-tab-title-store'
import {
  bindAppPaneForegroundAgentStore,
  paneForegroundAgentStoreFor
} from './pane-foreground-agent-store'
import {
  bindAppTerminalInputActivityStore,
  terminalInputActivityStoreFor
} from './terminal-input-activity-store'

type SubscribableStore = {
  getState: () => Partial<AppState>
  subscribe: (
    listener: (state: Partial<AppState>, previous: Partial<AppState>) => void
  ) => () => void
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
  const foreground = paneForegroundAgentStoreFor(store)
  const inputActivity = terminalInputActivityStoreFor(store)
  store.subscribe((next, previous) => {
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
      // Also retire input-activity and foreground-agent overrides for any closed terminal tab.
      if (
        (inputActivity.size > 0 || foreground.entries.size > 0) &&
        previous.tabsByWorktree &&
        next.tabsByWorktree &&
        next.tabsByWorktree !== previous.tabsByWorktree
      ) {
        const removedPrefixes = collectRemovedTabPrefixes(
          previous.tabsByWorktree,
          next.tabsByWorktree
        )
        if (removedPrefixes.length > 0) {
          if (inputActivity.size > 0) {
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
          if (foreground.entries.size > 0 && next.paneForegroundAgentByPaneKey) {
            foreground.clearByTabPrefixes(removedPrefixes, next.paneForegroundAgentByPaneKey)
          }
        }
      }
    }
    if (
      previous.paneForegroundAgentByPaneKey &&
      next.paneForegroundAgentByPaneKey &&
      next.paneForegroundAgentByPaneKey !== previous.paneForegroundAgentByPaneKey
    ) {
      foreground.syncFromStateTransition(
        previous.paneForegroundAgentByPaneKey,
        next.paneForegroundAgentByPaneKey
      )
    }
    if (
      inputActivity.size > 0 &&
      previous.lastTerminalInputAtByPaneKey &&
      next.lastTerminalInputAtByPaneKey &&
      next.lastTerminalInputAtByPaneKey !== previous.lastTerminalInputAtByPaneKey
    ) {
      const changes = readRecordChanges(
        next.lastTerminalInputAtByPaneKey,
        previous.lastTerminalInputAtByPaneKey
      )
      if (changes?.kind === 'addressed') {
        const toDelete: string[] = []
        for (const paneKey of changes.keys) {
          if (!Object.hasOwn(next.lastTerminalInputAtByPaneKey, paneKey)) {
            toDelete.push(paneKey)
          }
        }
        if (toDelete.length > 0) {
          inputActivity.deleteKeys(toDelete)
        }
      } else if (changes !== null) {
        inputActivity.reset()
      }
    }
  })
}

function collectRemovedTabPrefixes(
  previous: AppState['tabsByWorktree'],
  next: AppState['tabsByWorktree']
): string[] {
  const changes = readRecordChanges(next, previous)
  const prefixes: string[] = []
  if (changes?.kind === 'addressed') {
    for (const worktreeId of changes.keys) {
      const prevTabs = previous[worktreeId] ?? []
      if (prevTabs.length === 0) {
        continue
      }
      const nextIds = new Set((next[worktreeId] ?? []).map((tab) => tab.id))
      for (const tab of prevTabs) {
        if (!nextIds.has(tab.id)) {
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
  bindAppPaneForegroundAgentStore(store)
  bindAppTerminalInputActivityStore(store)
  ensureKeyedStoreSync(store)
}
