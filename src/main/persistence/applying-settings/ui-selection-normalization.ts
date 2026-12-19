import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import { getDefaultUIState } from '../../../shared/orca-profiles/constants'
import {
  parseRightSidebarExplorerView,
  parseRightSidebarTab
} from '../../../shared/ui-chrome/window-chrome-ui-state'
import {
  clampRightSidebarSplitRatio,
  DEFAULT_RIGHT_SIDEBAR_SPLIT_RATIO,
  parseRightSidebarSecondaryTab
} from '../../../shared/ui-chrome/right-sidebar-split'

export function normalizeGroupBy(groupBy: unknown): PersistedState['ui']['groupBy'] {
  if (
    groupBy === 'none' ||
    groupBy === 'workspace-status' ||
    groupBy === 'repo' ||
    groupBy === 'pr-status'
  ) {
    return groupBy
  }
  if (groupBy === 'flat') {
    return 'none'
  }
  return getDefaultUIState().groupBy
}

/** Drops non-boolean values and unsafe record keys from a persisted per-worktree flag map. */
function normalizeBooleanByWorktree(value: unknown): Record<string, boolean> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return {}
  }
  const out: Record<string, boolean> = {}
  for (const [worktreeId, flag] of Object.entries(value as Record<string, unknown>)) {
    if (
      !worktreeId ||
      worktreeId === '__proto__' ||
      worktreeId === 'constructor' ||
      worktreeId === 'prototype' ||
      typeof flag !== 'boolean'
    ) {
      continue
    }
    out[worktreeId] = flag
  }
  return out
}

/** Normalizes the persisted per-worktree Explorer dotfile visibility map. */
export function normalizeShowDotfilesByWorktree(value: unknown): Record<string, boolean> {
  return normalizeBooleanByWorktree(value)
}

/** Normalizes the persisted per-worktree notification mute map. */
export function normalizeNotificationsMutedByWorktree(value: unknown): Record<string, boolean> {
  return normalizeBooleanByWorktree(value)
}

export function normalizeSortBy(sortBy: unknown): PersistedState['ui']['sortBy'] {
  if (
    sortBy === 'smart' ||
    sortBy === 'recent' ||
    sortBy === 'repo' ||
    sortBy === 'name' ||
    sortBy === 'manual'
  ) {
    return sortBy
  }
  return getDefaultUIState().sortBy
}

export function normalizeProjectOrderBy(
  projectOrderBy: unknown
): PersistedState['ui']['projectOrderBy'] {
  if (projectOrderBy === 'manual' || projectOrderBy === 'recent') {
    return projectOrderBy
  }
  return getDefaultUIState().projectOrderBy
}

export function normalizeRightSidebarTab(tab: unknown): PersistedState['ui']['rightSidebarTab'] {
  return parseRightSidebarTab(tab) ?? getDefaultUIState().rightSidebarTab
}

export function normalizeRightSidebarSecondaryTab(
  tab: unknown
): NonNullable<PersistedState['ui']['rightSidebarSecondaryTab']> | null {
  return parseRightSidebarSecondaryTab(tab) ?? null
}

export function normalizeRightSidebarSplitRatio(ratio: unknown): number {
  return clampRightSidebarSplitRatio(ratio) ?? DEFAULT_RIGHT_SIDEBAR_SPLIT_RATIO
}

export function normalizeRightSidebarExplorerView(
  view: unknown,
  tab?: unknown
): PersistedState['ui']['rightSidebarExplorerView'] {
  return parseRightSidebarExplorerView(view, tab) ?? getDefaultUIState().rightSidebarExplorerView
}
