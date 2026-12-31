import type { SavedBrowserTabs } from '#shared/backend/backend-saved-browser-tabs'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { SavedBrowserTabsSource } from './browser-extension-discarded-tabs'
import type { WorkspaceSessionWriteListener } from '../../../persistence/loading-store/workspace-sessions/workspace-session-write-listeners'

type HostDelta = SavedBrowserTabs['hosts'][number]
type SavedPages = NonNullable<NonNullable<HostDelta['pages']>[string]>
type HostState = {
  hostId: ExecutionHostId
  tabs: NonNullable<HostDelta['tabs']>
  pages: Record<string, SavedPages>
}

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
  watchSavedBrowserTabs(watching: boolean): Promise<void>
}): SavedBrowserTabsSource & { connectionChanged(connected: boolean): void; dispose(): void } {
  let connected = false
  let ready: Promise<void> | undefined
  let latestRequest: Promise<void> | undefined
  let retryDelay = 1_000
  let retry: ReturnType<typeof setTimeout> | undefined
  let syncing = false
  let lastSeq = 0
  let resyncing = false
  let listener: WorkspaceSessionWriteListener | undefined
  let hosts = new Map<string, HostState>()
  const sessions = new Map<Electron.Session, Set<string>>()

  function cancelRetry(): void {
    clearTimeout(retry)
    retry = undefined
  }

  function sync(): void {
    const watching = sessions.size > 0
    if (syncing || !connected || (!retry && Boolean(ready) === watching)) {
      return
    }
    cancelRetry()
    syncing = true
    try {
      const request = core.watchSavedBrowserTabs(watching)
      latestRequest = request
      void request.catch(() => {
        if (connected && latestRequest === request) {
          retry = setTimeout(sync, retryDelay)
          retryDelay = Math.min(30_000, retryDelay * 2)
          resyncing = false
        }
        console.warn('[browser-extensions] Could not sync saved tabs')
      })
      ready = watching ? request : undefined
    } finally {
      syncing = false
    }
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
      if (!sessions.size) {
        retryDelay = 1_000
        sync()
      }
    }
  }

  accept = (snapshot) => {
    if (!connected || !sessions.size) {
      return
    }
    if (!snapshot.full && snapshot.seq !== lastSeq + 1) {
      if (!resyncing) {
        resyncing = true
        ready = undefined
        sync()
      }
      return
    }
    lastSeq = snapshot.seq
    resyncing = false
    if (snapshot.full) {
      retryDelay = 1_000
      ready = retry ? Promise.resolve() : ready
      cancelRetry()
      hosts = new Map()
    } else if (snapshot.hostIds) {
      hosts = new Map(
        snapshot.hostIds.map((id) => [id, hosts.get(id) ?? { hostId: id, tabs: [], pages: {} }])
      )
    }
    for (const delta of snapshot.hosts) {
      const cur = hosts.get(delta.hostId) ?? { hostId: delta.hostId, tabs: [], pages: {} }
      const pages = delta.pages ? { ...cur.pages } : cur.pages
      for (const [key, list] of Object.entries(delta.pages ?? {})) {
        if (list) {
          pages[key] = list
        } else {
          delete pages[key]
        }
      }
      hosts.set(delta.hostId, { hostId: delta.hostId, tabs: delta.tabs ?? cur.tabs, pages })
    }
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
      cancelRetry()
      retryDelay = 1_000
      latestRequest = undefined
      connected = next
      ready = undefined
      lastSeq = 0
      resyncing = false
      sync()
    },
    dispose() {
      endLoad = undefined
      sessions.clear()
      sync()
      connected = false
      accept = undefined
      beginLoad = undefined
    }
  }
}
