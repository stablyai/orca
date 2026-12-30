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

export function watchSavedBrowserTabs(
  store: Store,
  notify: (snapshot: SavedBrowserTabs) => Promise<void>
): () => void {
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
  let deliveryFailed = false

  function publish(written: string | null): void {
    const hostIds = store.getWorkspaceSessionHostIds()
    if (
      previous &&
      !deliveryFailed &&
      previous.length === hostIds.length &&
      previous.every((last, i) => {
        const s = store.getWorkspaceSession(last.hostId)
        return (
          last.hostId === hostIds[i] &&
          last.tabsRef === s.browserTabsByWorktree &&
          last.pagesRef === s.browserPagesByWorkspace
        )
      })
    ) {
      return
    }
    const prevHosts = deliveryFailed ? undefined : previous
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
    deliveryFailed = false
    if (!full && !hostOrderChanged && !hosts.length) {
      return
    }
    void notify({
      op: 'savedBrowserTabs',
      seq: ++seq,
      full,
      written: normalizeExecutionHostId(written),
      ...(hostOrderChanged ? { hostIds } : {}),
      hosts
    }).catch(() => {
      deliveryFailed = true
    })
  }
  publish(null)
  return store.onWorkspaceSessionWritten(publish)
}
