import type { BrowserClientRetainedRendererPage } from './browser-client-page-retained-state'

// Pages this window handed to Memory Saver; their guest loss is a free, not a failure.
const discards = new Map<string, { pending: boolean }>()
// The server takes only metadata newer than it has seen, so a remade page continues the count.
const freedMetadataRevisions = new Map<
  string,
  { browserPageId: string; pageHostGeneration: number; revision: number }
>()
// The kept keys of each page, so a retirement prunes its own page's older generations without
// scanning every page this window ever retired.
const freedKeysByPage = new Map<string, Set<string>>()

function forgetFreedRevision(key: string): void {
  const kept = freedMetadataRevisions.get(key)
  if (!kept) {
    return
  }
  freedMetadataRevisions.delete(key)
  const keys = freedKeysByPage.get(kept.browserPageId)
  keys?.delete(key)
  if (keys?.size === 0) {
    freedKeysByPage.delete(kept.browserPageId)
  }
}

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
export function keepFreedBrowserClientPageRevision(page: BrowserClientRetainedRendererPage): void {
  const { browserPageId, pageHostGeneration } = page.identity
  const keys = freedKeysByPage.get(browserPageId) ?? new Set<string>()
  for (const key of keys) {
    // Why: a newer generation replaces the page, so its older counts can never be taken again.
    if ((freedMetadataRevisions.get(key)?.pageHostGeneration ?? 0) < pageHostGeneration) {
      forgetFreedRevision(key)
    }
  }
  const revision = Math.max(
    page.metadataRevision,
    freedMetadataRevisions.get(page.key)?.revision ?? 0
  )
  freedMetadataRevisions.set(page.key, { browserPageId, pageHostGeneration, revision })
  keys.add(page.key)
  freedKeysByPage.set(browserPageId, keys)
}

export function takeFreedBrowserClientPageRevision(key: string): number {
  const revision = freedMetadataRevisions.get(key)?.revision ?? 0
  forgetFreedRevision(key)
  return revision
}
