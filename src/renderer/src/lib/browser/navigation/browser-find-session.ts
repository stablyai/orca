import { useAppStore } from '@/store'
import { findPage } from '@/store/slices/browser/pages/browser-page-records'

const findQueriesByPageId = new Map<string, string>()

export function saveBrowserFindQuery(pageId: string, query: string): void {
  if (!query) {
    return
  }
  const { browserPagesByWorkspace } = useAppStore.getState()
  // Host-side closes drop unmounted pages without calling clearBrowserFindQuery.
  for (const savedPageId of findQueriesByPageId.keys()) {
    if (!findPage(browserPagesByWorkspace, savedPageId)) {
      findQueriesByPageId.delete(savedPageId)
    }
  }
  if (findPage(browserPagesByWorkspace, pageId)) {
    findQueriesByPageId.set(pageId, query)
  }
}

export function consumeBrowserFindQuery(pageId: string): string {
  const query = findQueriesByPageId.get(pageId) ?? ''
  findQueriesByPageId.delete(pageId)
  return query
}

export function clearBrowserFindQuery(pageId: string): void {
  findQueriesByPageId.delete(pageId)
}
