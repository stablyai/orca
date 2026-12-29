import { isWorkspaceItemRow, workspaceRowIdentity } from '../listing/renderable-rows'
import {
  getRevealBoundsVisibility,
  getRevealTargetBounds,
  revealElementInScrollContainer,
  type SidebarRevealScroll
} from './worktree-sidebar-reveal'
import { getMountedWorktreeOptions, getWorktreeOptionId } from '../rows/option-dom'
import { getRenderRowOptionId } from './active-descendant-option'
import type { RenderRow } from '../listing/render-row'
import type { PendingSidebarWorktreeReveal } from '@/store/slices/ui/ui-slice-contract-core'

function pickOnScreenWorktreeOption(
  container: HTMLElement,
  worktreeId: string,
  preferredOptionId: string | undefined,
  matches: (option: HTMLElement) => boolean
): HTMLElement | undefined {
  let fullyVisible: HTMLElement | undefined
  let partlyVisible: HTMLElement | undefined
  for (const option of getMountedWorktreeOptions(worktreeId, container)) {
    if (!matches(option)) {
      continue
    }
    const bounds = getRevealTargetBounds(container, option)
    const visibility = bounds ? getRevealBoundsVisibility(container, bounds) : 'hidden'
    if (visibility === 'full') {
      if (option.id === preferredOptionId) {
        return option
      }
      fullyVisible ??= option
    } else if (visibility === 'partial') {
      partlyVisible ??= option
    }
  }
  return fullyVisible ?? partlyVisible
}

// Why: aria-current follows isActiveSidebarWorkspace, which also matches SSH rows a runtime host owns.
export function findOnScreenActiveWorktreeOption(
  container: HTMLElement,
  worktreeId: string
): HTMLElement | undefined {
  return pickOnScreenWorktreeOption(
    container,
    worktreeId,
    undefined,
    (option) => option.getAttribute('aria-current') === 'page'
  )
}

export function getPreferredMountedWorktreeOptionId(
  container: HTMLElement,
  targetRow: RenderRow,
  request: PendingSidebarWorktreeReveal
): string | undefined {
  if (request.rowKey) {
    return getWorktreeOptionId(request.rowKey)
  }
  const targetOptionId = getRenderRowOptionId(targetRow)
  // Prefer an on-screen pinned copy of the resolved row, even for a logical runtime request.
  const identity = isWorkspaceItemRow(targetRow) ? workspaceRowIdentity(targetRow) : undefined
  return (
    pickOnScreenWorktreeOption(
      container,
      request.worktreeId,
      targetOptionId,
      (option) => option.dataset.worktreeHostIdentity === identity
    )?.id ?? targetOptionId
  )
}

export function revealMountedWorktreeElement(
  container: HTMLElement,
  worktreeId: string,
  behavior: ScrollBehavior,
  optionId?: string,
  onScrollIssued?: (targetTop: number) => void,
  scrollTo?: SidebarRevealScroll
): HTMLElement | null {
  const element = optionId
    ? document.getElementById(optionId)
    : getMountedWorktreeOptions(worktreeId, container)[0]
  if (!element || !container.contains(element)) {
    return null
  }
  return revealElementInScrollContainer(container, element, behavior, onScrollIssued, scrollTo)
    ? element
    : null
}

export function revealMountedSidebarRowElement(
  container: HTMLElement,
  rowKey: string,
  behavior: ScrollBehavior,
  onScrollIssued?: (targetTop: number) => void,
  scrollTo?: SidebarRevealScroll
): HTMLElement | null {
  const element = document.getElementById(getWorktreeOptionId(rowKey))
  if (!element || !container.contains(element)) {
    return null
  }
  return revealElementInScrollContainer(container, element, behavior, onScrollIssued, scrollTo)
    ? element
    : null
}
