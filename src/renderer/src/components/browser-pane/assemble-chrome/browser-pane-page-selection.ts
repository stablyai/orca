import type { BrowserPage } from '../../../../../shared/browser/workspaces/browser-workspace-types'

const EMPTY_BROWSER_PAGES: BrowserPage[] = []
const visiblePages = new WeakMap<Document, Map<string, number>>()

export function getBrowserPagesForWorkspace(
  browserPagesByWorkspace: Record<string, BrowserPage[]>,
  workspaceId: string
): BrowserPage[] {
  return browserPagesByWorkspace[workspaceId] ?? EMPTY_BROWSER_PAGES
}

export function registerVisibleBrowserPage(doc: Document, pageId: string): () => void {
  const pages = visiblePages.get(doc) ?? new Map<string, number>()
  visiblePages.set(doc, pages)
  pages.set(pageId, (pages.get(pageId) ?? 0) + 1)
  return () => {
    const count = pages.get(pageId) ?? 0
    if (count <= 1) {
      pages.delete(pageId)
    } else {
      pages.set(pageId, count - 1)
    }
  }
}

export function isVisibleBrowserPage(doc: Document, pageId: string): boolean {
  return visiblePages.get(doc)?.has(pageId) === true
}
