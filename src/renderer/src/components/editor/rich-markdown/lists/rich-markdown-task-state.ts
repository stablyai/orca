import type { Editor } from '@tiptap/core'
import { closeHistory } from '@tiptap/pm/history'
import type { Attrs } from '@tiptap/pm/model'

export function taskAttributes(marker: string) {
  return {
    checked: marker === 'x' || marker === 'X',
    taskMarker: marker === '/' || marker === '-' ? marker : null
  }
}

export function taskSymbol(attrs?: Attrs): string {
  if (attrs?.taskMarker === '/' || attrs?.taskMarker === '-') {
    return attrs.taskMarker
  }
  return attrs?.checked ? 'x' : ' '
}

export function setTaskSymbol(editor: Editor, item: HTMLElement, marker: string): void {
  const parent = item.parentElement
  if (editor.isDestroyed || !editor.isEditable || !parent || !editor.view.dom.contains(item)) {
    return
  }
  const index = Array.from(parent.children).indexOf(item)
  const pos = editor.view.posAtDOM(parent, index)
  const node = editor.state.doc.nodeAt(pos)
  if (node?.type.name !== 'taskItem' || editor.view.nodeDOM(pos) !== item) {
    return
  }
  if (taskSymbol(node.attrs) !== marker) {
    const tr = editor.state.tr.setNodeMarkup(pos, undefined, {
      ...node.attrs,
      ...taskAttributes(marker)
    })
    editor.view.dispatch(closeHistory(tr))
  }
  editor.view.focus()
}
