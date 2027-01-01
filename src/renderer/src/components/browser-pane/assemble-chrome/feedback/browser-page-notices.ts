import { useCallback, useSyncExternalStore } from 'react'

/** What main asks the person about each browser page, at most one notice per page. */
type BrowserPageNotices<Notice> = {
  get: (browserPageId: string) => Notice | null
  set: (browserPageId: string, notice: Notice | null) => void
  pageIds: () => string[]
  clear: () => void
  subscribe: (browserPageId: string, listener: () => void) => () => void
}

export function createBrowserPageNotices<Notice>(): BrowserPageNotices<Notice> {
  const noticesByPageId = new Map<string, Notice>()
  const listenersByPageId = new Map<string, Set<() => void>>()

  const notifyPage = (browserPageId: string): void => {
    for (const listener of listenersByPageId.get(browserPageId) ?? []) {
      listener()
    }
  }

  return {
    get: (browserPageId) => noticesByPageId.get(browserPageId) ?? null,
    set: (browserPageId, notice) => {
      if (notice) {
        noticesByPageId.set(browserPageId, notice)
      } else {
        noticesByPageId.delete(browserPageId)
      }
      notifyPage(browserPageId)
    },
    pageIds: () => [...noticesByPageId.keys()],
    clear: () => {
      const pageIds = [...noticesByPageId.keys()]
      noticesByPageId.clear()
      pageIds.forEach(notifyPage)
    },
    subscribe: (browserPageId, listener) => {
      let bucket = listenersByPageId.get(browserPageId)
      if (!bucket) {
        bucket = new Set()
        listenersByPageId.set(browserPageId, bucket)
      }
      bucket.add(listener)
      return () => {
        bucket.delete(listener)
        if (bucket.size === 0 && listenersByPageId.get(browserPageId) === bucket) {
          listenersByPageId.delete(browserPageId)
        }
      }
    }
  }
}

export function useBrowserPageNotice<Notice>(
  notices: BrowserPageNotices<Notice>,
  browserPageId: string
): Notice | null {
  const subscribe = useCallback(
    (onStoreChange: () => void) => notices.subscribe(browserPageId, onStoreChange),
    [notices, browserPageId]
  )
  const getSnapshot = useCallback(() => notices.get(browserPageId), [notices, browserPageId])
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}
