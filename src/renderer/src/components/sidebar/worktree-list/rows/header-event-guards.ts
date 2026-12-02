import type React from 'react'
import '../drag/project-header-drag'
import { isRepoHeaderActionTarget } from '../drag/project-header-drag-contract'
import { isProjectOrPinnedSectionGroupKey } from '../../../../../../shared/sidebar-list/sections/group-keys'
import type { RenderRow } from '../listing/render-row'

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

// Notices, pending creates and nested group headers sit under a header without adding to its count.
function sectionHeaderHasChildRows(rows: readonly RenderRow[], index: number): boolean {
  const header = rows[index]
  if (header?.type !== 'header') {
    return false
  }
  if (header.count > 0) {
    return true
  }
  const next = rows[index + 1]
  if (!next || next.type === 'host-header') {
    return false
  }
  return next.type !== 'header' || (next.projectGroupDepth ?? 0) > (header.projectGroupDepth ?? 0)
}

const collapsibleHeaderKeysCache = new WeakMap<readonly RenderRow[], ReadonlySet<string>>()

/** Collapse keys with rows to hide; host-section copies share a key, so any copy's rows count. */
export function getCollapsibleSectionHeaderKeys(rows: readonly RenderRow[]): ReadonlySet<string> {
  let keys = collapsibleHeaderKeysCache.get(rows)
  if (!keys) {
    const collapsible = new Set<string>()
    rows.forEach((row, index) => {
      if (row.type === 'header' && sectionHeaderHasChildRows(rows, index)) {
        collapsible.add(row.collapseKey ?? row.key)
      }
    })
    keys = collapsible
    collapsibleHeaderKeysCache.set(rows, keys)
  }
  return keys
}

// Alt/Option-click toggles all projects and Pinned together.
export function toggleSectionHeaderCollapse(
  event: { altKey: boolean },
  section: { collapseKey: string; canToggle: boolean },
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
  // Why: a click may undo a stored collapse but must not store one that hides nothing (#54594).
  if (section.canToggle) {
    ctx.toggleGroupWithScrollAnchor(section.collapseKey)
  }
}
