import type { Worktree } from '../../../../../../shared/worktree/types'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'

const WORKTREE_CARD_CONTENT_TARGET_SELECTOR = '[data-worktree-card-parent-content]'
const WORKTREE_DRAG_ROW_SELECTOR = '[data-worktree-drag-id]'
// Folder workspace rows take drops as parents without joining reorder groups. Not the card surface's
// data-worktree-lineage-drop-target, which marks the outlined card and names no row.
const LINEAGE_DROP_ROW_SELECTOR = `${WORKTREE_DRAG_ROW_SELECTOR}, [data-worktree-lineage-drop-row]`

const REORDER_GUTTER_RATIO = 0.2
const REORDER_GUTTER_MAX_HEIGHT_PX = 8

type VerticalRect = Pick<DOMRect, 'top' | 'bottom'>

export function isWorktreeLineageDropZoneHit(args: {
  pointerY: number
  rect: VerticalRect
}): boolean {
  const height = Math.max(0, args.rect.bottom - args.rect.top)
  if (height <= 0) {
    return false
  }

  const gutterHeight = Math.min(height * REORDER_GUTTER_RATIO, REORDER_GUTTER_MAX_HEIGHT_PX)
  const zoneTop = args.rect.top + gutterHeight
  const zoneBottom = args.rect.bottom - gutterHeight
  return args.pointerY >= zoneTop && args.pointerY <= zoneBottom
}

export function getWorktreeLineageDropTargetIdentity(args: {
  container: HTMLElement
  target: Element
  pointerY: number
}): string | null {
  const rowTarget = args.target.closest<HTMLElement>(LINEAGE_DROP_ROW_SELECTOR)
  if (!rowTarget || !args.container.contains(rowTarget)) {
    return null
  }

  const contentTarget = rowTarget.querySelector<HTMLElement>(WORKTREE_CARD_CONTENT_TARGET_SELECTOR)
  if (!contentTarget || contentTarget.closest(LINEAGE_DROP_ROW_SELECTOR) !== rowTarget) {
    return null
  }

  const rect = contentTarget.getBoundingClientRect()
  // Legacy cards include descendants inside parent content; keep their rows out of its hit zone.
  const firstChildRow = contentTarget.querySelector<HTMLElement>(WORKTREE_DRAG_ROW_SELECTOR)
  const bottom = firstChildRow
    ? Math.min(rect.bottom, firstChildRow.getBoundingClientRect().top)
    : rect.bottom
  if (
    !isWorktreeLineageDropZoneHit({
      pointerY: args.pointerY,
      rect: { top: rect.top, bottom }
    })
  ) {
    return null
  }

  // Host identity, so a drop names the row's own machine even when a twin shares its id.
  return rowTarget.getAttribute('data-worktree-host-identity')
}

/** Where a reorder dropped: the pointer, and the insertion line it committed to, in client pixels. */
export type WorktreeReorderDropPoint = {
  clientX: number
  clientY: number
  lineClientY: number
  retainedParentIdentities?: ReadonlySet<string>
}

export function getWorktreeReorderDropPoint(
  pointer: { clientX: number; clientY: number },
  drop: { dropIndicatorY: number },
  container: HTMLElement | null
): WorktreeReorderDropPoint | undefined {
  if (!container) {
    return undefined
  }
  return {
    clientX: pointer.clientX,
    clientY: pointer.clientY,
    // The indicator is in scroll-content pixels.
    lineClientY: container.getBoundingClientRect().top + drop.dropIndicatorY - container.scrollTop
  }
}

/** The full logical parent surface, including unmounted descendants and closing padding. */
export function isReorderInsideParentBounds(
  point: WorktreeReorderDropPoint | undefined,
  rect: Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'> | undefined
): boolean {
  return (
    point !== undefined &&
    rect !== undefined &&
    point.clientX >= rect.left &&
    point.clientX <= rect.right &&
    point.clientY >= rect.top &&
    point.clientY <= rect.bottom &&
    point.lineClientY > rect.top &&
    point.lineClientY < rect.bottom
  )
}

type PickedCopy = Pick<Worktree, 'id' | 'hostId'>

// Use the parent the user sees, including a previous drop the host hasn't confirmed yet.
export function getReorderUnnestRows(args: {
  pickedCopies: readonly PickedCopy[]
  sourceGroupIdentities: readonly string[]
  folderParentOf: (identity: string) => string | undefined
  workspaceParentOf: (identity: string) => string | undefined
  keepsParent: (parentIdentity: string) => boolean
}): PickedCopy[] {
  return args.pickedCopies.filter((copy) => {
    const identity = getWorktreeHostIdentity(copy)
    if (!args.sourceGroupIdentities.includes(identity)) {
      return false
    }
    const folderParent = args.folderParentOf(identity)
    const parent = folderParent ?? args.workspaceParentOf(identity)
    if (parent === undefined || args.keepsParent(parent)) {
      return false
    }
    // A flat card keeps its parent when this section does not show that parent.
    return folderParent !== undefined || args.sourceGroupIdentities.includes(parent)
  })
}
