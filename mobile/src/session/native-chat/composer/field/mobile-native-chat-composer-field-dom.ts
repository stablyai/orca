import type { EditorState } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'
import * as promptDoc from './mobile-bot-prompt-document.web'

export function revealCaret(view: EditorView): void {
  const box = view.dom.getBoundingClientRect()
  if (box.bottom > box.top) {
    const c = view.coordsAtPos(view.state.selection.head)
    view.dom.scrollTop +=
      c.top < box.top ? c.top - box.top : c.bottom > box.bottom ? c.bottom - box.bottom : 0
  }
}

export function bindCaretRevealOnResize(view: EditorView): () => void {
  const { dom } = view
  if (typeof ResizeObserver !== 'function') {
    return () => {}
  }
  let size = ''
  const resize = new ResizeObserver(() => {
    const next = `${dom.clientWidth},${dom.clientHeight}`
    if (size && next !== size && document.activeElement === dom) {
      revealCaret(view)
    }
    size = next
  })
  resize.observe(dom)
  return () => resize.disconnect()
}

export function readNativeChatComposerSelection({ doc, selection }: EditorState) {
  const start = promptDoc.promptTextOffset(doc, selection.from)
  const end = promptDoc.promptTextOffset(doc, selection.to)
  return { nativeEvent: { selection: { start, end }, text: promptDoc.promptText(doc) } }
}
