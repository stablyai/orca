import { useLayoutEffect } from 'react'
import type { EditorView } from '@tiptap/pm/view'
import type { Editor } from '@tiptap/react'
import { useAppStoreKey } from '@/store/use-app-store-keys'

export function useRichMarkdownCodeWrap(editor: Editor | null): boolean {
  // Numbered code never wraps, so each number stays on its line.
  const wrap = useAppStoreKey(
    'settings',
    (settings) =>
      settings?.editorWordWrap !== false && settings?.markdownCodeBlockLineNumbers !== true
  )
  useLayoutEffect(() => {
    if (!wrap && editor && !editor.isDestroyed) {
      const { from, to } = editor.state.selection
      revealCodeBlockRange(editor.view, from, to)
    }
  }, [editor, wrap])
  return wrap
}

export function revealCodeBlockRange(view: EditorView, from: number, to: number): void {
  const block = view
    .domAtPos(from, 1)
    .node.parentElement?.closest<HTMLElement>(
      '[data-wrap-code="false"] .rich-markdown-code-block-wrapper pre'
    )
  if (!block || block.scrollWidth <= block.clientWidth) {
    return
  }
  const start = view.coordsAtPos(from)
  const end = from === to ? start : view.coordsAtPos(to, -1)
  const width = Math.abs(end.left - start.left)
  const fits = width <= block.clientWidth && end.top < start.bottom
  const left =
    (fits ? Math.min(start.left, end.left) : start.left) - block.getBoundingClientRect().left
  if (left < 0 || left + width > block.clientWidth) {
    block.scrollLeft += fits ? left - (block.clientWidth - width) / 2 : Math.floor(left)
  }
}
