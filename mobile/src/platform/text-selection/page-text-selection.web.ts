/** Whether the page holds a non-empty text selection, such as a reply passage being picked. */
export function pageHasTextSelection(): boolean {
  const selection = document.getSelection()
  return selection !== null && !selection.isCollapsed && selection.toString().trim() !== ''
}
