import { useEffect } from 'react'
import type { StoreApi } from 'zustand'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { ownWorkspaceEntries } from '@/lib/workspace/ownership/own-workspace-entries'
import {
  selectDetectedWorktreesByRepo,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import {
  isAutoPinWorktreeChatTabsEnabled,
  isEligibleWorktreeChatTab,
  isWorktreeChatAutoPinExcluded
} from '@/store/slices/tabs/worktree-chat-auto-pin-policy'

function autoPinWorktreeChatsOnce(
  store: StoreApi<AppState>,
  touchedWorktreeIds: ReadonlySet<string> | null
): void {
  const initial = store.getState()
  if (!initial.workspaceSessionReady || !isAutoPinWorktreeChatTabsEnabled(initial)) {
    return
  }
  const tabIdsToPin: string[] = []
  for (const [worktreeId, tabs] of ownWorkspaceEntries(initial.unifiedTabsByWorktree)) {
    if (touchedWorktreeIds !== null && !touchedWorktreeIds.has(worktreeId)) {
      continue
    }
    for (const tab of tabs) {
      if (
        !tab.isPinned &&
        isEligibleWorktreeChatTab(initial, tab) &&
        !isWorktreeChatAutoPinExcluded(initial, tab.entityId)
      ) {
        tabIdsToPin.push(tab.id)
      }
    }
  }
  for (const tabId of tabIdsToPin) {
    store.getState().pinTab(tabId, { recordInteraction: false })
  }
}

function autoPinInputsChanged(state: AppState, previous: AppState): boolean {
  return (
    state.workspaceSessionReady !== previous.workspaceSessionReady ||
    state.settings?.autoPinWorktreeChatTabs !== previous.settings?.autoPinWorktreeChatTabs ||
    state.settings?.autoPinWorktreeChatUnpinnedSessionIds !==
      previous.settings?.autoPinWorktreeChatUnpinnedSessionIds ||
    state.repos !== previous.repos ||
    selectWorktreesByRepo(state) !== selectWorktreesByRepo(previous) ||
    selectDetectedWorktreesByRepo(state) !== selectDetectedWorktreesByRepo(previous)
  )
}

/** Auto-pins eligible native chat tabs in Orca worktrees whenever the setting is enabled or new tabs arrive. */
export function installWorktreeChatAutoPin(store: StoreApi<AppState> = useAppStore): () => void {
  let running = false
  let disposed = false
  let scheduled = false
  let scanAll = false
  const pendingWorktreeIds = new Set<string>()

  const flush = (): void => {
    scheduled = false
    if (disposed || running) {
      return
    }
    const scope = scanAll ? null : new Set(pendingWorktreeIds)
    scanAll = false
    pendingWorktreeIds.clear()
    if (!isAutoPinWorktreeChatTabsEnabled(store.getState())) {
      return
    }
    running = true
    try {
      autoPinWorktreeChatsOnce(store, scope)
    } finally {
      running = false
    }
  }

  // Defer to a microtask so layout-frame flushes settle before sending setTabProps back to main.
  const schedule = (worktreeIds: readonly string[] | null): void => {
    if (disposed || !isAutoPinWorktreeChatTabsEnabled(store.getState())) {
      return
    }
    if (worktreeIds === null) {
      scanAll = true
    } else if (!scanAll) {
      for (const worktreeId of worktreeIds) {
        pendingWorktreeIds.add(worktreeId)
      }
    }
    if (!scheduled) {
      scheduled = true
      queueMicrotask(flush)
    }
  }

  const unsubscribe = store.subscribe((state, previous) => {
    if (!isAutoPinWorktreeChatTabsEnabled(state)) {
      return
    }
    if (autoPinInputsChanged(state, previous)) {
      schedule(null)
    } else if (state.unifiedTabsByWorktree !== previous.unifiedTabsByWorktree) {
      const changed: string[] = []
      for (const [worktreeId, tabs] of ownWorkspaceEntries(state.unifiedTabsByWorktree)) {
        if (tabs !== previous.unifiedTabsByWorktree[worktreeId]) {
          changed.push(worktreeId)
        }
      }
      if (changed.length > 0) {
        schedule(changed)
      }
    }
  })
  schedule(null)
  return () => {
    disposed = true
    unsubscribe()
  }
}

export function useWorktreeChatAutoPin(): void {
  useEffect(() => installWorktreeChatAutoPin(), [])
}
