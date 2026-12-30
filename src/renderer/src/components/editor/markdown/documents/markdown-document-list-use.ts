import type { MarkdownDocument } from '../../../../../../shared/file-listing/file-document'

type FirstUseListener = (documents: readonly MarkdownDocument[]) => boolean

// Each used list, and whether its first use started a relist that will replace it.
const usedLists = new WeakMap<readonly MarkdownDocument[], boolean>()
const firstUseListeners = new Set<FirstUseListener>()

export const isMarkdownDocumentListUsed = (documents: readonly MarkdownDocument[]): boolean =>
  usedLists.has(documents)

/** Records that a link or suggestion draws on this list; true when a relist is about to replace it. */
export function markMarkdownDocumentListUsed(documents: readonly MarkdownDocument[]): boolean {
  let relisting = usedLists.get(documents)
  if (relisting === undefined) {
    relisting = false
    for (const listener of firstUseListeners) {
      relisting = listener(documents) || relisting
    }
    usedLists.set(documents, relisting)
  }
  return relisting
}

/** Runs while React renders, so a listener may only schedule work; it returns whether it did. */
export function onMarkdownDocumentListFirstUse(listener: FirstUseListener): () => void {
  firstUseListeners.add(listener)
  return () => firstUseListeners.delete(listener)
}
