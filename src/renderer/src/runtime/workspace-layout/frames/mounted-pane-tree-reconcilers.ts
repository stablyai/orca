// Reconcile mounted TerminalPane managers right after a layout frame flushes so their React state updates batch into Commit #1.

import { readRecordChanges } from '@/store/record-transitions/keyed-record-change-reads'
import type { AppState } from '@/store/types'
import type { WorkspaceLayoutCache } from '@/store/workspace-layout/workspace-layout-cache'
import { followFramePaneMoves, recoverFramePaneDrafts } from './frame-moved-terminal-panes'

type MountedPaneTreeReconciler = () => void

const reconcilersByTabId = new Map<string, MountedPaneTreeReconciler>()

/** Register a mounted TerminalPane's frame-tree reconciler; returns its cleanup. */
export function registerMountedPaneTreeReconciler(
  tabId: string,
  reconcile: MountedPaneTreeReconciler
): () => void {
  reconcilersByTabId.set(tabId, reconcile)
  return () => {
    if (reconcilersByTabId.get(tabId) === reconcile) {
      reconcilersByTabId.delete(tabId)
    }
  }
}

function changedPaneTree(previous: AppState, current: AppState, ids: Iterable<string>): boolean {
  for (const id of ids) {
    const oldRoot = previous.terminalLayoutsByTabId[id]?.root
    if (oldRoot && oldRoot !== current.terminalLayoutsByTabId[id]?.root) {
      return true
    }
  }
  return false
}

/** Transfer pane state even for unmounted tabs, then update the affected managers. */
export function reconcileFramePanes(
  previous: AppState,
  current: AppState,
  cache: WorkspaceLayoutCache,
  changed: readonly string[],
  streamOpen: boolean
): void {
  if (streamOpen && changed.length) {
    recoverFramePaneDrafts(cache, changed, current.transferAgentPaneAuthority)
  }
  const before = previous.terminalLayoutsByTabId
  const after = current.terminalLayoutsByTabId
  if (before === after) {
    return
  }
  const changes = readRecordChanges(after, before)
  if (changes?.kind !== 'addressed' || changedPaneTree(previous, current, changes.keys)) {
    followFramePaneMoves(previous, current, cache, changed)
  }
  if (reconcilersByTabId.size === 0) {
    return
  }
  if (changes?.kind === 'addressed') {
    for (const tabId of changes.keys) {
      reconcilersByTabId.get(tabId)?.()
    }
    return
  }
  for (const tabId of reconcilersByTabId.keys()) {
    if (after[tabId] !== before[tabId]) {
      reconcilersByTabId.get(tabId)?.()
    }
  }
}
