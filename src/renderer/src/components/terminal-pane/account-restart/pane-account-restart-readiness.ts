import type { AppState } from '@/store/types'
import { useAppStore } from '@/store/index'

/** PTYs whose queued account restart this tab runs: any Codex at once, and this tab's own Claude and agy panes. */
export function selectReadyAccountRestartPtyIds(state: AppState, tabId: string): string[] {
  const pending = state.pendingPaneAccountRestarts
  const ready = Object.keys(pending).filter((ptyId) => pending[ptyId] === 'codex')
  const ptyIdsByLeafId = state.terminalLayoutsByTabId[tabId]?.ptyIdsByLeafId ?? {}
  for (const ptyId of Object.values(ptyIdsByLeafId)) {
    if (pending[ptyId] && pending[ptyId] !== 'codex') {
      ready.push(ptyId)
    }
  }
  return ready
}

/**
 * Whether `ptyId`'s queued restart can still run (nothing consumed it yet). A Claude restart no longer
 * waits for the turn to end, so a Restart clicked on the Orca Cloud strip needs no override here.
 */
export function isAccountRestartReady(
  state: AppState,
  _tabId: string,
  _leafId: string,
  ptyId: string
): boolean {
  const queued = state.pendingPaneAccountRestarts[ptyId]
  return queued === 'codex' || queued === 'claude'
}

const paneBoundListeners = new Map<string, Set<() => void>>()

/** A queued restart can arrive before its pane's transport attaches; the attach must wake the tab's executor. */
export function notifyQueuedRestartPaneBound(tabId: string, ptyId: string): void {
  if (!(ptyId in useAppStore.getState().pendingPaneAccountRestarts)) {
    return
  }
  for (const listener of paneBoundListeners.get(tabId) ?? []) {
    listener()
  }
}

export function onQueuedRestartPaneBound(tabId: string, listener: () => void): () => void {
  const listeners = paneBoundListeners.get(tabId) ?? new Set()
  listeners.add(listener)
  paneBoundListeners.set(tabId, listeners)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      paneBoundListeners.delete(tabId)
    }
  }
}
