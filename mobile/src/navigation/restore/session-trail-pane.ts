import { use, useEffect, useSyncExternalStore } from 'react'
import { makePaneKey } from '../../../../src/shared/workspace-layout/stable-pane-id'
import { chatPaneKey } from '../../../../src/shared/agent-session/view/structured-agent-session-projection'
import type { MobileSessionTab } from '../../session/tabs/mobile-session-tabs'
import { BackClaimScopeContext } from '../route-shown'

// The pane each session screen on the page's stack shows, by its stack entry, for the trail the page reports.
const panes = new Map<string, string>()
const listeners = new Set<() => void>()
let version = 0

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

function setPane(routeKey: string, paneKey: string | null): void {
  if ((panes.get(routeKey) ?? null) === paneKey) {
    return
  }
  if (paneKey === null) {
    panes.delete(routeKey)
  } else {
    panes.set(routeKey, paneKey)
  }
  version += 1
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

/** Call on a session screen: its stack entry then restores on the tab it shows. `settled` is false
 *  until the host's tabs are in, as the tab shown before then is not yet the one asked for. */
export function useReportedTrailPane(
  tab: MobileSessionTab | null | undefined,
  settled: boolean
): void {
  const routeKey = use(BackClaimScopeContext)
  const paneKey = settled ? trailPaneKeyOf(tab) : null
  useEffect(() => {
    // Keep the last pane through a reconnect's empty strip.
    if (routeKey !== null && paneKey !== null) {
      setPane(routeKey, paneKey)
    }
  }, [routeKey, paneKey])
  useEffect(() => (routeKey === null ? undefined : () => setPane(routeKey, null)), [routeKey])
}

export function useTrailPanes(): (routeKey: string) => string | null {
  useSyncExternalStore(
    subscribe,
    () => version,
    () => version
  )
  return (routeKey) => panes.get(routeKey) ?? null
}
