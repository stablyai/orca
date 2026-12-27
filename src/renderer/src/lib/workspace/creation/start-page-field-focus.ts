/** The name field, wherever it is: the search for an issue, PR or branch has it in its own card. */
export function nameInputOf(page: Element | null | undefined): HTMLElement | null {
  const input = '[data-workspace-name-input]'
  return (
    document.querySelector<HTMLElement>(`[data-workspace-source-panel] ${input}`) ??
    page?.querySelector<HTMLElement>(input) ??
    null
  )
}

/** Where typing starts: the task, or what stands in for it. */
export function focusStartPageField(page: Element | null | undefined): void {
  const field =
    page?.querySelector<HTMLElement>(
      '[data-native-chat-prompt-editor], [data-start-page-command]'
    ) ?? page?.querySelector<HTMLElement>('[data-workspace-name-input]')
  const selection = document.getSelection()
  const keepsCaret = field?.contains(selection?.anchorNode ?? null)
  field?.focus({ preventScroll: true })
  // A box that lost its caret to a click elsewhere would otherwise take it back at the start.
  if (field?.isContentEditable && selection && !keepsCaret) {
    selection.selectAllChildren(field)
    selection.collapseToEnd()
  }
}

/** After a choice under or in the box: back to the page's field, as the chat's own pickers do. */
export function focusOpenStartPage(): void {
  focusStartPageField(document.querySelector('[data-start-page]:not([hidden])'))
}
