import type { MarkdownDocument } from '../../../../../../shared/file-listing/file-document'

type FirstUseListener = (documents: readonly MarkdownDocument[]) => boolean

const usedLists = new WeakSet<readonly MarkdownDocument[]>()
const firstUseListeners = new Set<FirstUseListener>()

export const isMarkdownDocumentListUsed = (documents: readonly MarkdownDocument[]): boolean =>
  usedLists.has(documents)

/** Records that a link or suggestion draws on this list; true when that starts an overdue relist. */
export function markMarkdownDocumentListUsed(documents: readonly MarkdownDocument[]): boolean {
  if (usedLists.has(documents)) {
    return false
  }
  usedLists.add(documents)
  let relisting = false
  for (const listener of firstUseListeners) {
    relisting = listener(documents) || relisting
  }
  return relisting
}

/** Runs while React renders, so a listener may only schedule work; it returns whether it did. */
export function onMarkdownDocumentListFirstUse(listener: FirstUseListener): () => void {
  firstUseListeners.add(listener)
  return () => firstUseListeners.delete(listener)
}
