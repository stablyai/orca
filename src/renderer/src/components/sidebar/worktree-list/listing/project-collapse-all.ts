import { recordCollapsedGroupChanges } from '@/store/slices/ui/collapsed-group-toggle'
import {
  isProjectGroupHeaderKey,
  isProjectOrPinnedSectionGroupKey,
  isProjectSectionGroupKey
} from '../../../../../../shared/sidebar-list/sections/group-keys'
import type { HostSectionRow } from '../../../../../../shared/sidebar-list/hosts/host-section-rows'
import { getCollapsibleSectionHeaderKeys } from '../rows/header-event-guards'
import { computeUnmountedSidebarRows } from './visible-worktrees'

function withoutCollapsedProjectGroups(collapsedGroups: ReadonlySet<string>): Set<string> {
  return new Set([...collapsedGroups].filter((key) => !isProjectGroupHeaderKey(key)))
}

export function getProjectGroupDescendantCollapseKeys(
  collapsedGroups: ReadonlySet<string>,
  groupKey: string
): string[] {
  const expanded = withoutCollapsedProjectGroups(collapsedGroups)
  // A folded host section would hide the rows of projects only that host has.
  const rows = computeUnmountedSidebarRows(
    new Set([...expanded].filter((key) => !key.startsWith('host:')))
  )
  const collapsible = getCollapsibleSectionHeaderKeys(rows)
  const keys = new Set<string>()
  let groupDepth: number | null = null
  for (const row of rows) {
    if (row.type === 'host-header') {
      groupDepth = null
      continue
    }
    if (row.type !== 'header') {
      continue
    }
    const depth = row.projectGroupDepth ?? 0
    if (groupDepth !== null && depth > groupDepth) {
      const key = row.collapseKey ?? row.key
      if (isProjectSectionGroupKey(key) && collapsible.has(key)) {
        keys.add(key)
      }
      continue
    }
    groupDepth = row.key === groupKey ? depth : null
  }
  return [...keys]
}

export function getRenderedProjectCollapseKeys(
  rows: readonly HostSectionRow[],
  visibleKeys?: readonly string[]
): string[] {
  const keys = new Set(visibleKeys)
  for (const row of rows) {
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
    const expanded = withoutCollapsedProjectGroups(collapsedGroups)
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
