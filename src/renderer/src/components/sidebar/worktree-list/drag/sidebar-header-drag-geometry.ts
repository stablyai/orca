function getHeaderDragNumberAttribute(element: HTMLElement, attribute: string): number | undefined {
  const rawValue = element.getAttribute(attribute)
  if (rawValue === null) {
    return undefined
  }
  const value = Number(rawValue)
  return Number.isFinite(value) ? value : undefined
}

export function measureSidebarHeaderDragRect(
  element: HTMLElement,
  container: HTMLElement,
  containerRect: DOMRect,
  sectionEndAttribute: string
): { top: number; bottom: number; sectionBottom: number | undefined } {
  const rect = element.getBoundingClientRect()
  const virtualRow = element.closest<HTMLElement>('[data-worktree-virtual-row]')
  const virtualRowStart = virtualRow
    ? getHeaderDragNumberAttribute(virtualRow, 'data-worktree-virtual-row-start')
    : undefined
  const top =
    virtualRow && virtualRowStart !== undefined
      ? virtualRowStart + rect.top - virtualRow.getBoundingClientRect().top
      : rect.top - containerRect.top + container.scrollTop
  return {
    top,
    bottom: top + rect.height,
    sectionBottom: getHeaderDragNumberAttribute(element, sectionEndAttribute)
  }
}

export function botHeaderRect(frame: HTMLElement): DOMRect | undefined {
  const header = frame.hasAttribute('data-bot-sidebar-entry')
    ? frame.firstElementChild?.firstElementChild
    : null
  if (!header?.hasAttribute('data-project-group-header-drag-handle')) {
    return undefined
  }
  const rect = header.getBoundingClientRect()
  return rect.height > 0 ? rect : undefined
}
