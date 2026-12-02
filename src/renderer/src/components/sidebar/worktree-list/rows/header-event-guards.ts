import type React from 'react'
import '../drag/project-header-drag'
import { isRepoHeaderActionTarget } from '../drag/project-header-drag-contract'
import { isProjectOrPinnedSectionGroupKey } from '../../../../../../shared/sidebar-list/sections/group-keys'

export function stopRepoHeaderKeyboardToggle(event: React.KeyboardEvent<HTMLElement>): void {
  if (event.key === 'Enter' || event.key === ' ') {
    event.stopPropagation()
  }
}

export function stopNestedWorktreeCardBubble(event: React.SyntheticEvent<HTMLElement>): void {
  event.stopPropagation()
}

export function handleRepoHeaderActionPointerDown(event: React.PointerEvent<HTMLElement>): void {
  event.stopPropagation()
}

export function handleRepoHeaderCollapseAffordancePointerDown(
  event: React.PointerEvent<HTMLElement>
): void {
  event.stopPropagation()
}

export function stopRepoHeaderMenuEvent(event: React.SyntheticEvent<HTMLElement>): void {
  event.stopPropagation()
}

export function shouldIgnoreRepoHeaderToggle(event: React.SyntheticEvent<HTMLElement>): boolean {
  return isRepoHeaderActionTarget(event.target, event.currentTarget)
}

// An empty section draws no chevron, so a click may undo a stored collapse but never store a hidden one.
export function canToggleSectionHeader(section: { count: number; isCollapsed: boolean }): boolean {
  return section.count > 0 || section.isCollapsed
}

// Alt/Option-click toggles all projects and Pinned together.
export function toggleSectionHeaderCollapse(
  event: { altKey: boolean },
  section: { collapseKey: string; count: number; isCollapsed: boolean },
  ctx: { toggleGroupWithScrollAnchor: (key: string) => void; toggleAllProjects?: () => void }
): void {
  if (
    event.altKey &&
    ctx.toggleAllProjects &&
    isProjectOrPinnedSectionGroupKey(section.collapseKey)
  ) {
    ctx.toggleAllProjects()
    return
  }
  if (canToggleSectionHeader(section)) {
    ctx.toggleGroupWithScrollAnchor(section.collapseKey)
  }
}
