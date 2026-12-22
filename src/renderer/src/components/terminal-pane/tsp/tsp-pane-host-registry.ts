// Pane xterm → its TSP host, so React (cover portal, pane headers) and appearance code reach the host the PTY binding installed.
import { useCallback, useMemo, useSyncExternalStore } from 'react'
import type { TspHostSession } from '../../../../../shared/tsp/tsp-host-session'
import type { TspSurfaceSnapshot } from '../../../../../shared/tsp/tsp-document-contract'
import type { TerminalTspPaneHost } from './terminal-tsp-pane-host'
import { tspHasPrivateUseGlyph } from './tsp-named-icon'

const hostsByTerminal = new Map<object, TerminalTspPaneHost>()
const tabIdByHost = new Map<TerminalTspPaneHost, string>()
const listeners = new Set<() => void>()
/** Display titles also change when a hello arrives, a reset forgets it, or surfaces open and close. */
const titleListeners = new Set<() => void>()

function notifyTitles(): void {
  for (const listener of titleListeners) {
    listener()
  }
}

function notify(): void {
  for (const listener of listeners) {
    listener()
  }
  notifyTitles()
}

export function registerTspPaneHost(
  terminal: object,
  host: TerminalTspPaneHost,
  tabId: string
): () => void {
  hostsByTerminal.set(terminal, host)
  tabIdByHost.set(host, tabId)
  const stopTitleActivity = [
    host.session.subscribeProgram(notifyTitles),
    host.session.subscribeSurfaces(notifyTitles)
  ]
  notify()
  return () => {
    for (const stop of stopTitleActivity) {
      stop()
    }
    tabIdByHost.delete(host)
    if (hostsByTerminal.get(terminal) === host) {
      hostsByTerminal.delete(terminal)
      notify()
    } else {
      notifyTitles()
    }
  }
}

/** A terminal tab title as shown: Nerd Font glyphs become text while one of the tab's panes speaks TSP. */
export function tspTabDisplayTitle(tabId: string, title: string): string {
  if (!tspHasPrivateUseGlyph(title)) {
    return title
  }
  for (const [host, hostTabId] of tabIdByHost) {
    if (hostTabId === tabId) {
      const shown = host.displayTitle(title)
      if (shown !== title) {
        return shown
      }
    }
  }
  return title
}

/** Display-only: stored tab titles stay raw for the agent detection that reads them. */
export function useTspTabDisplayTitle(tabId: string | null, title: string): string {
  return useSyncExternalStore(
    subscribeTspTitleActivity,
    () => (tabId ? tspTabDisplayTitle(tabId, title) : title),
    () => title
  )
}

function subscribeTspTitleActivity(listener: () => void): () => void {
  titleListeners.add(listener)
  return () => {
    titleListeners.delete(listener)
  }
}

export function getTspPaneHost(terminal: object): TerminalTspPaneHost | undefined {
  return hostsByTerminal.get(terminal)
}

function subscribeTspPaneHosts(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** The pane's TSP session; null before the PTY binding installs its host. */
export function useTspPaneSession(terminal: object): TspHostSession | null {
  return useSyncExternalStore(
    subscribeTspPaneHosts,
    useCallback(() => hostsByTerminal.get(terminal)?.session ?? null, [terminal])
  )
}

/** The surface to draw: the topmost one not suspended (a screen surface covers an inline one). */
export function selectTspTopSurface(
  surfaces: readonly TspSurfaceSnapshot[]
): TspSurfaceSnapshot | undefined {
  for (let index = surfaces.length - 1; index >= 0; index -= 1) {
    if (!surfaces[index].suspended) {
      return surfaces[index]
    }
  }
  return undefined
}

/** The surface a cover draws; undefined while the pane shows xterm's own rows. */
export function readTspCoverSurface(session: TspHostSession): TspSurfaceSnapshot | undefined {
  return session.hasLiveSurface() ? selectTspTopSurface(session.getSurfaces()) : undefined
}

type CoverablePane = { readonly id: number; readonly terminal: object }

/** Ids of the panes a TSP cover currently draws over. */
export function useTspCoveredPaneIds(panes: readonly CoverablePane[]): ReadonlySet<number> {
  const subscribe = useCallback(
    (listener: () => void) => {
      let unsubscribeSessions: (() => void)[] = []
      // Hosts install after panes mount, so follow registry changes to reach every session.
      const subscribeSessions = (): void => {
        for (const unsubscribe of unsubscribeSessions) {
          unsubscribe()
        }
        unsubscribeSessions = panes.flatMap((pane) => {
          const host = hostsByTerminal.get(pane.terminal)
          return host ? [host.session.subscribeSurfaces(listener)] : []
        })
      }
      const onHostsChanged = (): void => {
        subscribeSessions()
        listener()
      }
      subscribeSessions()
      listeners.add(onHostsChanged)
      return () => {
        listeners.delete(onHostsChanged)
        for (const unsubscribe of unsubscribeSessions) {
          unsubscribe()
        }
      }
    },
    [panes]
  )
  const key = useSyncExternalStore(subscribe, () =>
    panes
      .filter((pane) => {
        const host = hostsByTerminal.get(pane.terminal)
        return host !== undefined && readTspCoverSurface(host.session) !== undefined
      })
      .map((pane) => pane.id)
      .join(',')
  )
  return useMemo(() => new Set(key ? key.split(',').map(Number) : []), [key])
}
