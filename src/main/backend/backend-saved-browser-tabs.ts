import type { SavedBrowserTabs } from '#shared/backend/backend-saved-browser-tabs'
import type { BrowserPage } from '#shared/browser/workspaces/browser-workspace-types'
import { persistedUIValuesEqual } from '#shared/collections/persisted-ui-equality'
import {
  normalizeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { Store } from '../persistence/loading-store/store'

type HostDelta = SavedBrowserTabs['hosts'][number]
type SavedTabs = NonNullable<HostDelta['tabs']>
type SavedPages = NonNullable<NonNullable<HostDelta['pages']>[string]>
type HostCache = {
  hostId: ExecutionHostId
  tabsRef: unknown
  pagesRef: unknown
  tabs: SavedTabs
  rawPages: Record<string, readonly BrowserPage[]>
  pages: Record<string, SavedPages>
}

// Keep refused writes until a full snapshot delivers them.
type PendingWrites = Map<ExecutionHostId, number | 'refused'>
const pendingByStore = new WeakMap<Store, PendingWrites>()

// A pending snapshot already reconciles this partition when it reaches the desktop.
export function savedTabsSaveResult(store: Store, result: unknown, hostId: string | null): unknown {
  const pending = pendingByStore.get(store)
  return pending?.has(normalizeExecutionHostId(hostId) ?? 'local')
    ? { pendingSavedTabs: result }
    : result
}

export function watchSavedBrowserTabs(
  store: Store,
  notify: (snapshot: SavedBrowserTabs) => Promise<void>,
  missed: ExecutionHostId[] = []
): { ready: Promise<void>; stop: () => ExecutionHostId[] } {
  const pending: PendingWrites = new Map(missed.map((id) => [id, 'refused'] as const))
  const pageCache = new WeakMap<BrowserPage, SavedPages[number]>()
  const projectPage = (p: BrowserPage): SavedPages[number] => {
    let hit = pageCache.get(p)
    if (!hit) {
      hit = {
        id: p.id,
        url: p.url,
        title: p.title,
        docLocation: Boolean(p.docLocation),
        remoteBrowserPageId: Boolean(p.remoteBrowserPageId),
        remoteBrowserPageClientHosted: Boolean(p.remoteBrowserPageClientHosted)
      }
      pageCache.set(p, hit)
    }
    return hit
  }

  let previous: HostCache[] | undefined
  let seq = 0
  let startFailed = false
  let retryDelay = 1_000
  let retry: ReturnType<typeof setTimeout> | undefined

  function unchanged(hostIds: readonly ExecutionHostId[]): boolean {
    return (
      previous !== undefined &&
      previous.length === hostIds.length &&
      previous.every((last, i) => {
        const s = store.getWorkspaceSession(last.hostId)
        return (
          last.hostId === hostIds[i] &&
          last.tabsRef === s.browserTabsByWorktree &&
          last.pagesRef === s.browserPagesByWorkspace
        )
      })
    )
  }

  async function publish(write?: string | null): Promise<void> {
    const hostIds = store.getWorkspaceSessionHostIds()
    if (unchanged(hostIds)) {
      return
    }
    const prevHosts = previous
    const full = !prevHosts
    const prevByHost = prevHosts ? new Map(prevHosts.map((h) => [h.hostId, h])) : undefined
    const hostOrderChanged =
      Boolean(prevHosts) &&
      (prevHosts!.length !== hostIds.length || prevHosts!.some((h, i) => h.hostId !== hostIds[i]))
    const nextCache: HostCache[] = []
    const hosts: HostDelta[] = []

    for (const hostId of hostIds) {
      const { browserTabsByWorktree: tabsRef, browserPagesByWorkspace: pagesRef } =
        store.getWorkspaceSession(hostId)
      const prev = prevByHost?.get(hostId)
      const tabsSame = Boolean(prev && prev.tabsRef === tabsRef)
      const tabs = tabsSame
        ? prev!.tabs
        : Object.values(tabsRef ?? {}).flatMap((g) =>
            g.map(({ id, sessionProfileId, sessionPartition }) => ({
              id,
              sessionProfileId,
              sessionPartition
            }))
          )
      const tabsChanged = full || !prev || (!tabsSame && !persistedUIValuesEqual(prev.tabs, tabs))
      const rawPages = pagesRef ?? {}
      const pages: Record<string, SavedPages> = prev && prev.pagesRef === pagesRef ? prev.pages : {}
      let pagesDelta: Record<string, SavedPages | null> | undefined
      if (!prev || prev.pagesRef !== pagesRef) {
        for (const [key, list] of Object.entries(rawPages)) {
          if (prev && prev.rawPages[key] === list) {
            pages[key] = prev.pages[key]
            continue
          }
          const projected = list.map(projectPage)
          pages[key] = projected
          if (full || !prev || !persistedUIValuesEqual(prev.pages[key], projected)) {
            pagesDelta ??= {}
            pagesDelta[key] = projected
          }
        }
        for (const key of Object.keys(prev?.pages ?? {})) {
          if (!(key in rawPages)) {
            pagesDelta ??= {}
            pagesDelta[key] = null
          }
        }
      }
      nextCache.push({ hostId, tabsRef, pagesRef, tabs, rawPages, pages })
      if (full || tabsChanged || pagesDelta) {
        hosts.push({
          hostId,
          ...(tabsChanged ? { tabs } : {}),
          ...(pagesDelta ? { pages: pagesDelta } : {})
        })
      }
    }

    previous = nextCache
    if (!full && !hostOrderChanged && !hosts.length) {
      return
    }
    const host = normalizeExecutionHostId(write)
    return deliver({
      op: 'savedBrowserTabs',
      seq: ++seq,
      full,
      written: write === null ? [...hostIds] : host ? [host] : [],
      ...(hostOrderChanged ? { hostIds } : {}),
      hosts
    })
  }

  async function deliver(snapshot: SavedBrowserTabs): Promise<void> {
    const { full, written, seq: revision } = snapshot
    if (full) {
      for (const [id, status] of pending) {
        if (status === 'refused' && !written.includes(id)) {
          written.push(id)
        }
      }
    }
    for (const id of written) {
      pending.set(id, revision)
    }
    let delivered = false
    try {
      await notify(snapshot)
      delivered = true
      if (full) {
        acknowledgeFullList()
      }
    } finally {
      for (const id of written) {
        if (pending.get(id) !== revision) {
          continue
        }
        if (delivered) {
          pending.delete(id)
        } else {
          pending.set(id, 'refused')
        }
      }
    }
  }

  function acknowledgeFullList(): void {
    startFailed = false
    retryDelay = 1_000
    // Another send may have failed before this full list was acknowledged.
    if (!previous && pendingByStore.get(store) === pending) {
      update()
    }
  }

  // The desktop retries a failed start. Later failures have no caller waiting for the list.
  const ready = publish().catch((error: unknown) => {
    startFailed = true
    clearTimeout(retry)
    previous = undefined
    throw error
  })
  function update(written?: string | null): void {
    clearTimeout(retry)
    retry = undefined
    void publish(written).catch(() => {
      previous = undefined
      if (!startFailed && !retry && pendingByStore.get(store) === pending) {
        retry = setTimeout(update, retryDelay)
        retryDelay = Math.min(30_000, retryDelay * 2)
      }
    })
  }
  const unsubscribe = store.onWorkspaceSessionWritten(update)
  pendingByStore.set(store, pending)
  return {
    ready,
    stop() {
      clearTimeout(retry)
      unsubscribe()
      if (pendingByStore.get(store) === pending) {
        pendingByStore.delete(store)
      }
      // A replacement watch follows a sequence gap, so its unacknowledged writes still count.
      return [...pending.keys()]
    }
  }
}
