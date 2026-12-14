export function isRowCenter(body: Element, clientY: number): boolean {
  const { top, height } = body.getBoundingClientRect()
  const inset = height / 4
  return clientY >= top + inset && clientY <= top + height - inset
}

export function entryBodyAt(hit: Element, clientY: number): string | undefined {
  const body = hit.closest('[data-bot-sidebar-drop-row]')
  if (!body || !isRowCenter(body, clientY)) {
    return undefined
  }
  return body.closest<HTMLElement>('[data-bot-sidebar-entry]')?.dataset.botSidebarEntry
}
