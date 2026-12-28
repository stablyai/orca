export function getVirtualRowAnchorRect(element: HTMLDivElement) {
  const { worktreeVirtualRowStart, worktreeVirtualRowSize, worktreeStickyHeaderActive } =
    element.dataset
  const parent = element.parentElement
  if (!parent || worktreeVirtualRowStart === undefined || worktreeVirtualRowSize === undefined) {
    return element.getBoundingClientRect()
  }

  // Why: measuring the sticky position can make scroll restoration oscillate.
  const top = parent.getBoundingClientRect().top + Number(worktreeVirtualRowStart)
  const height = Number(worktreeVirtualRowSize)
  return { top, height, bottom: top + height, isSticky: worktreeStickyHeaderActive !== undefined }
}
