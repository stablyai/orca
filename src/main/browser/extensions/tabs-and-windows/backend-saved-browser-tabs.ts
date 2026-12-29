import type { SavedBrowserTabs } from '#shared/backend/backend-saved-browser-tabs'
import type { SavedBrowserTabsSource } from './browser-extension-discarded-tabs'
import type { WorkspaceSessionWriteListener } from '../../../persistence/loading-store/workspace-sessions/workspace-session-write-listeners'

let accept: ((snapshot: SavedBrowserTabs) => void) | undefined
let beginLoad: ((session: Electron.Session) => { ready: Promise<void>; finish(): void }) | undefined

export function acceptSavedBrowserTabs(snapshot: SavedBrowserTabs): void {
  accept?.(snapshot)
}

export function beginSavedBrowserTabLoad(session: Electron.Session) {
  return beginLoad?.(session)
}

export function createBackendSavedBrowserTabs(core: {
  watchSavedBrowserTabs(generation: number | null): Promise<void>
}): SavedBrowserTabsSource & { connectionChanged(connected: boolean): void; dispose(): void } {
  let connected = false
  let generation = 0
  let ready: Promise<void> | undefined
  let listener: WorkspaceSessionWriteListener | undefined
  let hosts = new Map<string, SavedBrowserTabs['hosts'][number]>()
  const sessions = new Map<Electron.Session, number>()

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

  function release(session: Electron.Session): void {
    if (sessions.get(session) || session.extensions.getAllExtensions().length) {
      return
    }
    session.extensions.off('extension-unloaded', unloaded)
    sessions.delete(session)
    sync()
  }

  function unloaded(): void {
    for (const session of sessions.keys()) {
      release(session)
    }
  }

  beginLoad = (session) => {
    if (!sessions.has(session)) {
      session.extensions.on('extension-unloaded', unloaded)
    }
    sessions.set(session, (sessions.get(session) ?? 0) + 1)
    sync()
    return {
      ready: ready ?? Promise.resolve(),
      finish() {
        if (!sessions.has(session)) {
          return
        }
        sessions.set(session, (sessions.get(session) ?? 1) - 1)
        release(session)
      }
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
      for (const session of sessions.keys()) {
        session.extensions.off('extension-unloaded', unloaded)
      }
      sessions.clear()
      accept = undefined
      beginLoad = undefined
    }
  }
}
