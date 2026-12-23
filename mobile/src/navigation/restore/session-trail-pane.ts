import { use, useEffect, useSyncExternalStore } from 'react'
import { makePaneKey } from '../../../../src/shared/workspace-layout/stable-pane-id'
import { chatPaneKey } from '../../../../src/shared/agent-session/view/structured-agent-session-projection'
import type { MobileSessionTab } from '../../session/tabs/mobile-session-tabs'
import { BackClaimScopeContext } from '../route-shown'

// The pane each session screen on the page's stack shows, by its stack entry, for the trail the page reports.
let panes: ReadonlyMap<string, string> = new Map()
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

function setPane(routeKey: string, paneKey: string | null): void {
  if ((panes.get(routeKey) ?? null) === paneKey) {
    return
  }
  const next = new Map(panes)
  if (paneKey === null) {
    next.delete(routeKey)
  } else {
    next.set(routeKey, paneKey)
  }
  panes = next
  listeners.forEach((listener) => listener())
}

/** The key a pane request names this tab by; null for tabs no request can name (files, browser). */
export function trailPaneKeyOf(tab: MobileSessionTab | null | undefined): string | null {
  if (!tab) {
    return null
  }
  try {
    if (tab.type === 'agent-session') {
      return chatPaneKey(tab.sessionId)
    }
    if (tab.type === 'terminal' && tab.leafId) {
      return makePaneKey(tab.parentTabId ?? tab.id, tab.leafId)
    }
  } catch {
    // An id a pane key cannot carry: the entry restores without its pane.
  }
  return null
}

/** A rebuilt stack entry keeps the pane it was restored with until its screen has loaded its own. */
export function seedTrailPane(routeKey: string, paneKey: string): void {
  setPane(routeKey, paneKey)
}

/** The pane a stack entry holds before its screen has mounted: only a rebuilt entry has one. */
export function trailPaneOf(routeKey: string): string | null {
  return panes.get(routeKey) ?? null
}

/** Call on a session screen: its stack entry then restores on the tab it shows. `settled` is false
 *  until the host's tabs are in, as the tab shown before then is not yet the one asked for. */
export function useReportedTrailPane(
  tab: MobileSessionTab | null | undefined,
  settled: boolean
): void {
  const routeKey = use(BackClaimScopeContext)
  const paneKey = trailPaneKeyOf(tab)
  useEffect(() => {
    // Unsettled (loading, reconnecting) keeps the last pane; a settled file or browser tab clears it.
    if (routeKey !== null && settled) {
      setPane(routeKey, paneKey)
    }
  }, [routeKey, paneKey, settled])
  useEffect(() => (routeKey === null ? undefined : () => setPane(routeKey, null)), [routeKey])
}

export function useTrailPanes(): ReadonlyMap<string, string> {
  return useSyncExternalStore(
    subscribe,
    () => panes,
    () => panes
  )
}
