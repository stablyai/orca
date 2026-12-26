const findQueriesByPageId = new Map<string, string>()
const closedBrowserPageIds = new Set<string>()

export function saveBrowserFindQuery(pageId: string, query: string): void {
  if (closedBrowserPageIds.has(pageId)) {
    return
  }
  if (query) {
    findQueriesByPageId.set(pageId, query)
  } else {
    findQueriesByPageId.delete(pageId)
  }
}

export function consumeBrowserFindQuery(pageId: string): string {
  const query = findQueriesByPageId.get(pageId) ?? ''
  findQueriesByPageId.delete(pageId)
  return query
}

export function clearBrowserFindQuery(pageId: string): void {
  closedBrowserPageIds.add(pageId)
  findQueriesByPageId.delete(pageId)
  queueMicrotask(() => closedBrowserPageIds.delete(pageId))
}
