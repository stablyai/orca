import { recordCollapsedGroupChanges } from '@/store/slices/ui/collapsed-group-toggle'
import {
  isProjectGroupHeaderKey,
  isProjectOrPinnedSectionGroupKey
} from '../../../../../../shared/sidebar-list/sections/group-keys'
import type { HostSectionRow } from '../../../../../../shared/sidebar-list/hosts/host-section-rows'
import { computeUnmountedSidebarRows } from './visible-worktrees'

export function getRenderedProjectCollapseKeys(
  rows: readonly HostSectionRow[],
  expandingKeys?: readonly string[]
): string[] {
  const keys = new Set(expandingKeys)
  for (const row of rows) {
    // Clear a saved fold during Expand All without treating an inline project as collapsible.
    if (expandingKeys && row.type === 'item' && row.inlineProjectName !== undefined) {
      keys.add(row.sectionKey)
      continue
    }
    if (row.type !== 'header') {
      continue
    }
    const key = row.collapseKey ?? row.key
    if (isProjectOrPinnedSectionGroupKey(key)) {
      keys.add(key)
    }
  }
  return [...keys]
}

export function areAllProjectsCollapsed(
  projectKeys: readonly string[],
  collapsedGroups: ReadonlySet<string>
): boolean {
  return projectKeys.length > 0 && projectKeys.every((key) => collapsedGroups.has(key))
}

export function setAllProjectsCollapsed(
  collapsedGroups: ReadonlySet<string>,
  projectKeys: readonly string[],
  collapsed: boolean
): Set<string> {
  let keys = projectKeys
  // Reveal nested headers without lifting host or workspace filters.
  if (!collapsed && projectKeys.some(isProjectGroupHeaderKey)) {
    const expanded = new Set([...collapsedGroups].filter((key) => !isProjectGroupHeaderKey(key)))
    keys = getRenderedProjectCollapseKeys(computeUnmountedSidebarRows(expanded), projectKeys)
  }
  const next = new Set(collapsedGroups)
  for (const key of keys) {
    if (collapsed) {
      next.add(key)
    } else {
      next.delete(key)
    }
  }
  return recordCollapsedGroupChanges(collapsedGroups, next, keys)
}
