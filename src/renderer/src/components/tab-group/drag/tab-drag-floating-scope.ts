import { floatingGroupIdOf } from '../../../../../shared/floating-tab-group'

export function escapeCssAttrValue(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(value)
  }
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

/** Whether the pointer is over this worktree's open floating panel, which covers the main layout. */
export function isPointerOverOpenWorktreeFloatingPanel(
  worktreeId: string,
  pointer: { x: number; y: number }
): boolean {
  const panel = document.querySelector<HTMLElement>(
    `[data-worktree-floating-panel="${escapeCssAttrValue(worktreeId)}"]`
  )
  if (!panel || panel.getAttribute('aria-hidden') === 'true') {
    return false
  }
  const rect = panel.getBoundingClientRect()
  return (
    pointer.x >= rect.left &&
    pointer.x <= rect.right &&
    pointer.y >= rect.top &&
    pointer.y <= rect.bottom
  )
}

/** Tabs never move between the floating panel and the main layout, in either direction. */
export function tabDropCrossesFloatingPanel({
  groups,
  worktreeId,
  sourceGroupId,
  targetGroupId,
  pointer
}: {
  groups: readonly { id: string; floating?: true }[] | undefined
  worktreeId: string
  sourceGroupId: string
  targetGroupId: string
  pointer: { x: number; y: number } | null
}): boolean {
  const floatingGroupId = floatingGroupIdOf(groups)
  if (!floatingGroupId) {
    return false
  }
  const fromFloating = sourceGroupId === floatingGroupId
  if (fromFloating !== (targetGroupId === floatingGroupId)) {
    return true
  }
  // A main-layout drop released over the open panel would land in a group the panel hides.
  return (
    !fromFloating && pointer !== null && isPointerOverOpenWorktreeFloatingPanel(worktreeId, pointer)
  )
}
