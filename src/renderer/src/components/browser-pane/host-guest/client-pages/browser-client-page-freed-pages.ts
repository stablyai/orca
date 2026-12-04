import type { BrowserClientRetainedRendererPage } from './browser-client-page-retained-state'

// Pages this window handed to Memory Saver; their guest loss is a free, not a failure.
const freedPageIds = new Set<string>()
// The server takes only metadata newer than it has seen, so a remade page continues the count.
const freedMetadataRevisions = new Map<
  string,
  { browserPageId: string; pageHostGeneration: number; revision: number }
>()

export function markBrowserClientPageFreed(browserPageId: string): void {
  freedPageIds.add(browserPageId)
}

export function isBrowserClientPageFreed(browserPageId: string): boolean {
  return freedPageIds.has(browserPageId)
}

export function noteBrowserClientPageMounted(browserPageId: string): void {
  freedPageIds.delete(browserPageId)
}

/** Kept on every retirement: main can also re-park a page this window never freed, as after a failed reopen. */
export function keepFreedBrowserClientPageRevision(page: BrowserClientRetainedRendererPage): void {
  const { browserPageId, pageHostGeneration } = page.identity
  for (const [key, kept] of freedMetadataRevisions) {
    // Why: a newer generation replaces the page, so its older counts can never be taken again.
    if (kept.browserPageId === browserPageId && kept.pageHostGeneration < pageHostGeneration) {
      freedMetadataRevisions.delete(key)
    }
  }
  const revision = Math.max(
    page.metadataRevision,
    freedMetadataRevisions.get(page.key)?.revision ?? 0
  )
  freedMetadataRevisions.set(page.key, { browserPageId, pageHostGeneration, revision })
}

export function takeFreedBrowserClientPageRevision(key: string): number {
  const revision = freedMetadataRevisions.get(key)?.revision ?? 0
  freedMetadataRevisions.delete(key)
  return revision
}
