import type { EditorView } from '@tiptap/pm/view'
import { serializeRichMarkdownSliceForClipboard } from './rich-markdown-clipboard-serialization'
import { inspectRichMarkdownSourceOwningSlice } from './rich-markdown-source-owning-slice'
import { showRichMarkdownSourceOwningCutLimitError } from './rich-markdown-source-owning-cut-feedback'

/** Verify rich clipboard readback; false forbids deleting the cut selection after a limit or write rejection. */
export function writeRichMarkdownSliceToClipboard(
  clipboardData: DataTransfer,
  view: EditorView,
  { from, to }: { from: number; to: number },
  visibleText: string
): boolean {
  const { doc } = view.state
  const slice = doc.slice(from, to)
  const status = inspectRichMarkdownSourceOwningSlice(slice)
  if (status.containsSourceOwningNode && !status.canPreserve) {
    showRichMarkdownSourceOwningCutLimitError()
    return false
  }
  const serialized = serializeRichMarkdownSliceForClipboard(view, slice)
  // Same serializer and slice shape as a copy, so cut and copy write the same text.
  const plainText =
    view.someProp('clipboardTextSerializer', (toText) => toText(doc.slice(from, to, true), view)) ||
    visibleText
  clipboardData.setData('text/html', serialized.html)
  clipboardData.setData('text/plain', plainText)
  // Rejected clipboard writes must preserve content and explain why cutting was refused.
  if (
    typeof clipboardData.getData === 'function' &&
    (clipboardData.getData('text/html') !== serialized.html ||
      clipboardData.getData('text/plain') !== plainText)
  ) {
    showRichMarkdownSourceOwningCutLimitError()
    return false
  }
  return true
}
