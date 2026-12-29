import type { SavedBrowserTabs } from '#shared/backend/backend-saved-browser-tabs'
import type { SavedBrowserTabsSource } from './browser-extension-discarded-tabs'
import type { WorkspaceSessionWriteListener } from '../../../persistence/loading-store/workspace-sessions/workspace-session-write-listeners'

let accept: ((snapshot: SavedBrowserTabs) => void) | undefined
type ExtensionWatch = (session: Electron.Session, id: string) => Promise<void> | undefined
let beginLoad: ExtensionWatch | undefined
let endLoad: ((session: Electron.Session, id: string) => void) | undefined

export function acceptSavedBrowserTabs(snapshot: SavedBrowserTabs): void {
  accept?.(snapshot)
}

export function beginSavedBrowserTabLoad(session: Electron.Session, id: string) {
  return beginLoad?.(session, id)
}

export function forgetSavedBrowserTabConsumer(session: Electron.Session, id: string): void {
  endLoad?.(session, id)
}

export function createBackendSavedBrowserTabs(core: {
  watchSavedBrowserTabs(generation: number | null): Promise<void>
}): SavedBrowserTabsSource & { connectionChanged(connected: boolean): void; dispose(): void } {
  let connected = false
  let generation = 0
  let ready: Promise<void> | undefined
  let listener: WorkspaceSessionWriteListener | undefined
  let hosts = new Map<string, SavedBrowserTabs['hosts'][number]>()
  const sessions = new Map<Electron.Session, Set<string>>()

  function sync(): void {
    const watching = sessions.size > 0
    if (!connected || Boolean(ready) === watching) {
      return
    }
    generation++
    const request = core.watchSavedBrowserTabs(watching ? generation : null).catch(() => {
      console.warn('[browser-extensions] Could not sync saved tabs')
    })
    ready = watching ? request : undefined
  }

  beginLoad = (session, id) => {
    const ids = sessions.get(session) ?? new Set<string>()
    ids.add(id)
    sessions.set(session, ids)
    sync()
    return ready
  }

  endLoad = (session, id) => {
    const ids = sessions.get(session)
    if (ids?.delete(id) && ids.size === 0) {
      sessions.delete(session)
      sync()
    }
  }

  accept = (snapshot) => {
    if (!connected || snapshot.generation !== generation || !sessions.size) {
      return
    }
    hosts = new Map(snapshot.hosts.map((host) => [host.hostId, host]))
    listener?.(snapshot.written)
  }

  return {
    getWorkspaceSessionHostIds: () => Array.from(hosts.values(), (host) => host.hostId),
    getWorkspaceSession(hostId) {
      const host = hosts.get(hostId ?? 'local')
      return host
        ? { browserTabsByWorktree: { tabs: host.tabs }, browserPagesByWorkspace: host.pages }
        : {}
    },
    onWorkspaceSessionWritten(next) {
      listener = next
      return () => {
        listener = undefined
      }
    },
    connectionChanged(next) {
      connected = next
      ready = undefined
      sync()
    },
    dispose() {
      endLoad = undefined
      sessions.clear()
      accept = undefined
      beginLoad = undefined
    }
  }
}
