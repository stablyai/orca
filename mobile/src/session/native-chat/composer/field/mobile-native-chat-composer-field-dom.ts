import type { EditorState } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'
import * as promptDoc from './mobile-bot-prompt-document.web'

export function flushDomObserver(view: EditorView): void {
  const obs: unknown = Reflect.get(view, 'domObserver')
  const fn: unknown = obs && typeof obs === 'object' ? Reflect.get(obs, 'forceFlush') : null
  if (typeof fn === 'function') {
    Reflect.apply(fn, obs, [true])
  }
}

export function revealCaret(view: EditorView): void {
  const box = view.dom.getBoundingClientRect()
  if (box.bottom > box.top) {
    const c = view.coordsAtPos(view.state.selection.head)
    view.dom.scrollTop +=
      c.top < box.top ? c.top - box.top : c.bottom > box.bottom ? c.bottom - box.bottom : 0
  }
}

// iOS keeps the old marked range through a same-task blur and refocus; only focusing another field drops it.
export function refocusWithNewKeyboardSession(view: EditorView): void {
  const decoy = document.createElement('textarea')
  decoy.style.cssText = 'position:fixed;top:0;opacity:0;font-size:16px'
  view.dom.after(decoy)
  decoy.focus({ preventScroll: true })
  view.focus()
  decoy.remove()
}

export function bindLateCompositionRestore(
  view: EditorView,
  pending: { current: EditorState | null }
): () => void {
  // Bind after ProseMirror closes the old composition.
  const undoLateCommit = () => {
    if (pending.current) {
      flushDomObserver(view)
      view.updateState(pending.current)
      pending.current = null
    }
  }
  view.dom.addEventListener('compositionend', undoLateCommit)
  return () => view.dom.removeEventListener('compositionend', undoLateCommit)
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
