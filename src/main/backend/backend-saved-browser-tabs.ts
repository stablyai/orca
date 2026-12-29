import type { SavedBrowserTabs } from '#shared/backend/backend-saved-browser-tabs'
import { persistedUIValuesEqual } from '#shared/collections/persisted-ui-equality'
import {
  normalizeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { Store } from '../persistence/loading-store/store'

export function watchSavedBrowserTabs(
  store: Store,
  notify: (snapshot: SavedBrowserTabs) => Promise<void>
): () => void {
  let previous: SavedBrowserTabs['hosts'] | undefined
  function readMaps(hostId: ExecutionHostId) {
    const { browserTabsByWorktree, browserPagesByWorkspace } = store.getWorkspaceSession(hostId)
    return { hostId, browserTabsByWorktree, browserPagesByWorkspace }
  }
  let maps: ReturnType<typeof readMaps>[] = []
  function publish(written: string | null): void {
    const hostIds = store.getWorkspaceSessionHostIds()
    if (
      previous &&
      maps.length === hostIds.length &&
      maps.every((last, index) => {
        const session = store.getWorkspaceSession(last.hostId)
        return (
          last.hostId === hostIds[index] &&
          last.browserTabsByWorktree === session.browserTabsByWorktree &&
          last.browserPagesByWorkspace === session.browserPagesByWorkspace
        )
      })
    ) {
      return
    }
    maps = hostIds.map(readMaps)
    const hosts = maps.map(({ hostId, browserTabsByWorktree, browserPagesByWorkspace }) => {
      return {
        hostId,
        tabs: Object.values(browserTabsByWorktree ?? {}).flatMap((group) =>
          group.map(({ id, sessionProfileId, sessionPartition }) => ({
            id,
            sessionProfileId,
            sessionPartition
          }))
        ),
        pages: Object.fromEntries(
          Object.entries(browserPagesByWorkspace ?? {}).map(([key, pages]) => [
            key,
            pages.map((page) => ({
              id: page.id,
              url: page.url,
              title: page.title,
              docLocation: Boolean(page.docLocation),
              remoteBrowserPageId: Boolean(page.remoteBrowserPageId),
              remoteBrowserPageClientHosted: Boolean(page.remoteBrowserPageClientHosted)
            }))
          ])
        )
      }
    })
    if (persistedUIValuesEqual(previous, hosts)) {
      return
    }
    previous = hosts
    void notify({
      op: 'savedBrowserTabs',
      written: normalizeExecutionHostId(written),
      hosts
    })
  }
  publish(null)
  return store.onWorkspaceSessionWritten(publish)
}
