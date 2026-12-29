import type { SavedBrowserTabs } from '#shared/backend/backend-saved-browser-tabs'
import { persistedUIValuesEqual } from '#shared/collections/persisted-ui-equality'
import { normalizeExecutionHostId } from '#shared/execution-host/execution-host'
import type { Store } from '../persistence/loading-store/store'

export function watchSavedBrowserTabs(
  store: Store,
  generation: number,
  notify: (snapshot: SavedBrowserTabs) => Promise<void>
): () => void {
  let previous: SavedBrowserTabs['hosts'] | undefined
  function publish(written: string | null): void {
    const hosts = store.getWorkspaceSessionHostIds().map((hostId) => {
      const { browserTabsByWorktree, browserPagesByWorkspace } = store.getWorkspaceSession(hostId)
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
      generation,
      written: normalizeExecutionHostId(written),
      hosts
    })
  }
  publish(null)
  return store.onWorkspaceSessionWritten(publish)
}
