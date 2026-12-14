// Reconcile mounted TerminalPane managers right after a layout frame flushes so their React state updates batch into Commit #1.

import { readRecordChanges } from '@/store/record-transitions/keyed-record-change-reads'
import type { AppState } from '@/store/types'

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

/** Reconcile mounted tabs whose stored terminal layout changed during this frame flush. */
export function reconcileMountedPaneTreesAfterFlush(
  before: AppState['terminalLayoutsByTabId'],
  after: AppState['terminalLayoutsByTabId']
): void {
  if (before === after || reconcilersByTabId.size === 0) {
    return
  }
  const changes = readRecordChanges(after, before)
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
