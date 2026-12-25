export function hasTextSelectionInside(container: Node): boolean {
  const selection = window.getSelection()
  if (!selection || selection.toString().length === 0) {
    return false
  }
  return container.contains(selection.anchorNode) || container.contains(selection.focusNode)
}
