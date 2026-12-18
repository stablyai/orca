import type { EditorView } from '@tiptap/pm/view'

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
