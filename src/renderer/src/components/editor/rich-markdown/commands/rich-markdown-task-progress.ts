import type { Node as ProseMirrorNode } from '@tiptap/pm/model'

export type RichMarkdownTaskProgress = { done: number; total: number }

// Why: the toolbar asks on every transaction, and most of them (selection moves) leave the document untouched.
const progressByDocument = new WeakMap<ProseMirrorNode, RichMarkdownTaskProgress>()

/** Counts every checklist item in the document, nested ones included. */
export function countRichMarkdownTasks(doc: ProseMirrorNode): RichMarkdownTaskProgress {
  const cached = progressByDocument.get(doc)
  if (cached) {
    return cached
  }
  const progress = { done: 0, total: 0 }
  doc.descendants((node) => {
    if (node.type.name === 'taskItem') {
      progress.total += 1
      if (node.attrs.checked === true) {
        progress.done += 1
      }
    }
    return !node.isTextblock
  })
  progressByDocument.set(doc, progress)
  return progress
}
