import { scanLibrary } from './scan'
import type { LibrarySource, LibraryStore } from './types'

export * from './types'
export { isLibraryKind, parseLibraryFile, scanLibrary } from './scan'
export { createMemoryLibraryStore, createPgLibraryStore } from './store'

export type LibraryCheckout = { source: LibrarySource; root: string }

/** Git stays the source of truth: every call re-reads the checkouts and rewrites the cache from them. */
export async function indexLibrary(
  store: LibraryStore,
  checkouts: LibraryCheckout[]
): Promise<{ indexed: number }> {
  let indexed = 0
  for (const checkout of checkouts) {
    const entries = await scanLibrary(checkout.root, checkout.source)
    await store.replaceSource(checkout.source, entries)
    indexed += entries.length
  }
  return { indexed }
}
