function getHeaderDragNumberAttribute(element: HTMLElement, attribute: string): number | undefined {
  const rawValue = element.getAttribute(attribute)
  if (rawValue === null) {
    return undefined
  }
  const value = Number(rawValue)
  return Number.isFinite(value) ? value : undefined
}

function measureThreadHeading(
  element: HTMLElement,
  container: HTMLElement,
  containerRect: DOMRect,
  lastRowKey: string
): { top: number; bottom: number; sectionBottom: number } {
  const contentTop = containerRect.top - container.scrollTop
  const rect = element.getBoundingClientRect()
  // A pinned heading is drawn away from its place, which starts where the row before it ends.
  const rowBefore = element.closest('[data-thread-list-row]')?.previousElementSibling
  const top = (rowBefore?.getBoundingClientRect().bottom ?? rect.top) - contentTop
  const lastRow = container.querySelector(`[data-thread-list-row="${CSS.escape(lastRowKey)}"]`)
  return {
    top,
    bottom: top + rect.height,
    // Only a last row below the view is not mounted.
    sectionBottom: (lastRow?.getBoundingClientRect() ?? containerRect).bottom - contentTop
  }
}

export function measureSidebarHeaderDragRect(
  element: HTMLElement,
  container: HTMLElement,
  containerRect: DOMRect,
  sectionEndAttribute: string
): { top: number; bottom: number; sectionBottom: number | undefined } {
  const lastRowKey = element.dataset.threadSectionLastRow
  if (lastRowKey !== undefined) {
    return measureThreadHeading(element, container, containerRect, lastRowKey)
  }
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
