import {
  nativeChatSelectionText,
  shadowTreeSelection
} from '../../../../../../shared/native-chat/input/quotes/native-chat-quote-selection'
// Native menus act on what was pressed, so a selection the press missed is not offered.
export function menuPointMissesSelection(x: number, y: number): boolean {
  const selection = window.getSelection()
  const shadow = selection ? shadowTreeSelection(selection) : null
  // Without the shadow root named, the caret resolves to the diff card's host, outside its rows.
  const caret = document.caretPositionFromPoint?.(
    x,
    y,
    shadow?.host.shadowRoot ? { shadowRoots: [shadow.host.shadowRoot] } : undefined
  )
  const node = caret?.offsetNode
  // A text control's caret offset counts its value, not DOM children, so it maps to no DOM point.
  if (
    !caret ||
    !selection?.rangeCount ||
    node instanceof HTMLInputElement ||
    node instanceof HTMLTextAreaElement
  ) {
    return false
  }
  return !(shadow?.range ?? selection.getRangeAt(0)).isPointInRange(caret.offsetNode, caret.offset)
}

export function getNativeChatSelectedText(root: HTMLElement | null): string {
  const selection = window.getSelection()
  const shadow = selection ? shadowTreeSelection(selection) : null
  if (root && shadow) {
    return root.contains(shadow.host) ? selection!.toString() : ''
  }
  if (!root || !selection || selection.isCollapsed) {
    return ''
  }
  const anchor = selection.anchorNode
  const focus = selection.focusNode
  if (!nodeBelongsToRoot(anchor, root) || !nodeBelongsToRoot(focus, root)) {
    return ''
  }
  return nativeChatSelectionText(selection, root)
}

function nodeBelongsToRoot(node: Node | null, root: HTMLElement): boolean {
  return node !== null && root.contains(node)
}
