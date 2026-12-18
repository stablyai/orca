// Pane xterm → its TSP host, so React (cover portal, pane headers) and appearance code reach the host the PTY binding installed.
import { useCallback, useMemo, useSyncExternalStore } from 'react'
import type { TspHostSession } from '../../../../../shared/tsp/tsp-host-session'
import type { TspSurfaceSnapshot } from '../../../../../shared/tsp/tsp-document-contract'
import type { TerminalTspPaneHost } from './terminal-tsp-pane-host'

const hostsByTerminal = new Map<object, TerminalTspPaneHost>()
const listeners = new Set<() => void>()

function notify(): void {
  for (const listener of listeners) {
    listener()
  }
}

export function registerTspPaneHost(terminal: object, host: TerminalTspPaneHost): () => void {
  hostsByTerminal.set(terminal, host)
  notify()
  return () => {
    if (hostsByTerminal.get(terminal) === host) {
      hostsByTerminal.delete(terminal)
      notify()
    }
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
