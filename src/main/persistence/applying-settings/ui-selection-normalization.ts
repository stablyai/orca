import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import { getDefaultUIState } from '../../../shared/orca-profiles/constants'
import { isPluginPanelTabKey } from '../../../shared/plugins/manifest/plugin-manifest'
import { isWorkspaceGroupBy } from '../../../shared/workspace-view/workspace-group-by'

export function normalizeGroupBy(groupBy: unknown): PersistedState['ui']['groupBy'] {
  if (isWorkspaceGroupBy(groupBy)) {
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

export function normalizeTagOrderBy(tagOrderBy: unknown): PersistedState['ui']['tagOrderBy'] {
  if (tagOrderBy === 'name' || tagOrderBy === 'manual' || tagOrderBy === 'activity') {
    return tagOrderBy
  }
  return getDefaultUIState().tagOrderBy
}

export function normalizeRightSidebarTab(tab: unknown): PersistedState['ui']['rightSidebarTab'] {
  if (
    tab === 'explorer' ||
    tab === 'search' ||
    tab === 'vault' ||
    tab === 'workspaces' ||
    tab === 'pr-checks' ||
    tab === 'source-control' ||
    tab === 'checks' ||
    tab === 'ports' ||
    tab === 'bot-activity' ||
    tab === 'bot-automations' ||
    tab === 'bot-connectors' ||
    tab === 'bot-chats' ||
    tab === 'bot-people'
  ) {
    return tab
  }
  // Accept valid plugin panel keys so restored tabs do not fall back to Explorer.
  if (typeof tab === 'string' && isPluginPanelTabKey(tab)) {
    return tab
  }
  return getDefaultUIState().rightSidebarTab
}

export function normalizeRightSidebarExplorerView(
  view: unknown,
  tab?: unknown
): PersistedState['ui']['rightSidebarExplorerView'] {
  if (view === 'files' || view === 'search') {
    return view
  }
  // Legacy Search tabs lack explorer view; explicit views still take precedence.
  if (tab === 'search') {
    return 'search'
  }
  return getDefaultUIState().rightSidebarExplorerView
}
