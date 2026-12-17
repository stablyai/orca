export function isRowCenter(body: Element, clientY: number, offset = 0): boolean {
  const { top, height } = body.getBoundingClientRect()
  const inset = height / 4
  return clientY >= top - offset + inset && clientY <= top - offset + height - inset
}

export function entryBodyAt(hit: Element, clientY: number): string | undefined {
  const frame = hit.closest<HTMLElement>('[data-bot-sidebar-entry]')
  if (!frame) {
    return undefined
  }
  const slidingContent = frame.hasAttribute('data-bot-sidebar-entry-settling')
    ? frame.firstElementChild
    : null
  const body = slidingContent
    ? slidingContent.querySelector('[data-bot-sidebar-drop-row]')
    : hit.closest('[data-bot-sidebar-drop-row]')
  const offset = slidingContent
    ? slidingContent.getBoundingClientRect().top - frame.getBoundingClientRect().top
    : 0
  return body && isRowCenter(body, clientY, offset) ? frame.dataset.botSidebarEntry : undefined
}
