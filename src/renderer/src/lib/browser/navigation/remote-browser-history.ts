import { normalizeBrowserHistoryUrl } from '#shared/workspace-session/workspace-session-browser-history'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { subscribeAppStoreEntry } from '@/store/use-app-store-keys'

const lastVisitByPageId = new Map<string, { url: string; title: string }>()

export function readFiledRemoteBrowserHistoryUrl(pageId: string): string | undefined {
  return lastVisitByPageId.get(pageId)?.url
}

export function fileRemoteBrowserHistory(
  pageId: string,
  url: string,
  title: string,
  faviconUrl: string | null | undefined,
  explicitRevisit = false
): void {
  const handle = useAppStore.getState().remoteBrowserPageHandlesByPageId[pageId]
  if (!handle) {
    return
  }

  const previous = lastVisitByPageId.get(pageId)
  const normalizedUrl = normalizeBrowserHistoryUrl(url)
  const bump = explicitRevisit || previous?.url !== normalizedUrl
  if (!bump && previous?.title === title) {
    return
  }

  if (!previous) {
    // A stream can remount while the host page stays open. Forget its visit only when that page goes away.
    const unsubscribe = subscribeAppStoreEntry('remoteBrowserPageHandlesByPageId', pageId, () => {
      const current = useAppStore.getState().remoteBrowserPageHandlesByPageId[pageId]
      if (
        current?.environmentId !== handle.environmentId ||
        current.remotePageId !== handle.remotePageId
      ) {
        lastVisitByPageId.delete(pageId)
        unsubscribe()
      }
    })
  }

  lastVisitByPageId.set(pageId, { url: normalizedUrl, title })
  appStoreActions.addBrowserHistoryEntry(url, title, faviconUrl, { bump })
}
