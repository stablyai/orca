function getHeaderDragNumberAttribute(element: HTMLElement, attribute: string): number | undefined {
  const rawValue = element.getAttribute(attribute)
  if (rawValue === null) {
    return undefined
  }
  const value = Number(rawValue)
  return Number.isFinite(value) ? value : undefined
}

export type VirtualRowStartLookup = (rowIndex: number) => number | undefined

/**
 * Content Y where a render row starts, from the virtualizer's measured positions on mounted rows.
 * Why: estimated row heights put section ends far from the real rows once cards are measured.
 */
export function createVirtualRowStartLookup(container: HTMLElement): VirtualRowStartLookup {
  let rows: { index: number; start: number }[] | null = null
  return (rowIndex) => {
    if (!rows) {
      rows = []
      for (const element of container.querySelectorAll<HTMLElement>(
        '[data-worktree-virtual-row][data-index]'
      )) {
        const index = Number(element.dataset.index)
        const start = Number(element.dataset.worktreeVirtualRowStart)
        if (Number.isFinite(index) && Number.isFinite(start)) {
          rows.push({ index, start })
        }
      }
      rows.sort((left, right) => left.index - right.index)
    }
    // An unmounted end row lies outside the rendered window: take the next mounted row, or the list end.
    const next = rows.find((row) => row.index >= rowIndex)
    if (next) {
      return next.start
    }
    const content = container.querySelector<HTMLElement>('[data-worktree-sidebar-content]')
    return content ? content.offsetHeight : undefined
  }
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
  sectionEndRowAttribute: string,
  getRowStart: VirtualRowStartLookup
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
  const sectionEndRow = getHeaderDragNumberAttribute(element, sectionEndRowAttribute)
  return {
    top,
    bottom: top + rect.height,
    sectionBottom: sectionEndRow === undefined ? undefined : getRowStart(sectionEndRow)
  }
}
