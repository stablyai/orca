import type { BrowserClientRetainedRendererPage } from './browser-client-page-retained-state'

// Pages this window handed to Memory Saver; their guest loss is a free, not a failure.
const discards = new Map<string, { pending: boolean }>()
// The server takes only metadata newer than it has seen, so a remade page continues the count.
// Why a cap: every retirement keeps an entry, including pages closed for good, so the oldest go.
export const FREED_METADATA_REVISION_LIMIT = 256
const freedMetadataRevisions = new Map<
  string,
  { browserPageId: string; pageHostGeneration: number; revision: number }
>()

export function beginBrowserClientPageDiscard(browserPageId: string): (freed: boolean) => void {
  const discard = { pending: true }
  discards.set(browserPageId, discard)
  return (freed) => {
    if (discards.get(browserPageId) === discard) {
      if (freed) {
        discard.pending = false
      } else {
        discards.delete(browserPageId)
      }
    }
  }
}

export function isBrowserClientPageFreed(browserPageId: string): boolean {
  return discards.get(browserPageId)?.pending === false
}

export function isBrowserClientPageDiscardPending(browserPageId: string): boolean {
  return discards.get(browserPageId)?.pending === true
}

export function noteBrowserClientPageMounted(browserPageId: string): void {
  discards.delete(browserPageId)
}

/** Kept on every retirement: main can also re-park a page this window never freed, as after a failed reopen. */
export function keepFreedBrowserClientPageRevision(
  page: Pick<BrowserClientRetainedRendererPage, 'key' | 'identity' | 'metadataRevision'>
): void {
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
  // Delete first so the refreshed entry moves to the newest end of the insertion order.
  freedMetadataRevisions.delete(page.key)
  freedMetadataRevisions.set(page.key, { browserPageId, pageHostGeneration, revision })
  for (const key of freedMetadataRevisions.keys()) {
    if (freedMetadataRevisions.size <= FREED_METADATA_REVISION_LIMIT) {
      break
    }
    freedMetadataRevisions.delete(key)
  }
}

export function takeFreedBrowserClientPageRevision(key: string): number {
  const revision = freedMetadataRevisions.get(key)?.revision ?? 0
  freedMetadataRevisions.delete(key)
  return revision
}
