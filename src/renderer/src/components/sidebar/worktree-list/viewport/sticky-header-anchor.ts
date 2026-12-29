export function getVirtualRowAnchorRect(element: HTMLDivElement) {
  const { worktreeVirtualRowStart, worktreeVirtualRowSize, worktreeStickyHeaderActive } =
    element.dataset
  const parent = element.parentElement
  if (!parent || worktreeVirtualRowStart === undefined || worktreeVirtualRowSize === undefined) {
    return element.getBoundingClientRect()
  }

  // Why: measuring the sticky position can make scroll restoration oscillate.
  // Slots are in the list's own pixels; a zoomed sidebar paints them at viewport scale.
  const zoom = element.currentCSSZoom || 1
  const top = parent.getBoundingClientRect().top + Number(worktreeVirtualRowStart) * zoom
  const height = Number(worktreeVirtualRowSize) * zoom
  return { top, height, bottom: top + height, isSticky: worktreeStickyHeaderActive !== undefined }
}
