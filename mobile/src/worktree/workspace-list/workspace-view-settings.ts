// Sync phone view settings through the shared ui.get/ui.set store so edits converge across clients.

import type { WorkspaceStatusDefinition } from '../../../../src/shared/worktree/types'
import { withDefaultWorkspaceStatuses } from '../../../../src/shared/workspace/status/workspace-statuses'
import { DEFAULT_WORKSPACE_STATUSES } from '../../../../src/shared/workspace/status/workspace-status-defaults'
import {
  NO_WORKSPACE_ROW_FILTERS,
  WORKSPACE_ROW_FILTER_KEYS,
  WORKSPACE_ROW_FILTER_UI_FIELDS
} from '../../../../src/shared/workspace-view/workspace-row-filters'
import { resolveVisibleWorkspaceHostIds } from '../../../../src/shared/workspace-view/workspace-host-visibility'
import type { PersistedUIState } from '../../../../src/shared/orca-profiles/persisted-ui-state-types'
import type { WORKSPACE_VIEW_UI_FIELDS } from '../../../../src/shared/workspace-view/workspace-view-ui-fields'
import type { FilterState } from './workspace-list-types'
import type {
  AgentActivityDisplayMode,
  ProjectOrderBy,
  WorktreeCardProperty
} from '../../../../src/shared/ui-chrome/ui-chrome-types'
import { DEFAULT_WORKTREE_CARD_PROPERTIES } from '../../../../src/shared/worktree/row-display/card-properties'
import {
  WORKSPACE_GROUP_BY_CHOICES,
  WORKSPACE_SORT_BY_CHOICES
} from '../../../../src/shared/workspace-view/workspace-view-options'
import { getLineageGroupKey } from '../../../../src/shared/sidebar-list/sections/group-keys'

const LEGACY_MOBILE_LINEAGE_GROUP_PREFIX = 'workspace-lineage:'

/** Translates legacy `workspace-lineage:<encoded>` keys written by older mobile builds to `lineage:...`. */
export function normalizeLegacyMobileLineageGroupKey(key: string): string {
  if (!key.startsWith(LEGACY_MOBILE_LINEAGE_GROUP_PREFIX)) {
    return key
  }
  try {
    const decoded = decodeURIComponent(key.slice(LEGACY_MOBILE_LINEAGE_GROUP_PREFIX.length))
    return getLineageGroupKey(decoded.startsWith('|') ? decoded.slice(1) : decoded)
  } catch {
    return key
  }
}

/** Tracks per-host legacy `workspace-lineage:...` keys and clears them on expand (including pre-hydration). */
export function createLegacyLineageTracker() {
  let owner: unknown = null
  let keys: Map<string, string[]> | null = null
  const pending = new Set<string>()
  const resetFor = (nextOwner: unknown): void => {
    if (owner !== nextOwner) {
      owner = nextOwner
      keys = null
      pending.clear()
    }
  }
  return {
    sync(
      forOwner: unknown,
      raw: readonly string[] | undefined,
      clear: (key: string) => void
    ): string[] {
      resetFor(forOwner)
      const next = new Map<string, string[]>()
      for (const key of raw ?? []) {
        if (key.startsWith(LEGACY_MOBILE_LINEAGE_GROUP_PREFIX)) {
          const norm = normalizeLegacyMobileLineageGroupKey(key)
          next.set(norm, [...(next.get(norm) ?? []), key])
        }
      }
      const cleared = [...pending].filter((key) => {
        const aliases = next.get(key)
        aliases?.forEach(clear)
        return next.delete(key) && Boolean(aliases?.length)
      })
      pending.clear()
      keys = next
      return cleared
    },
    onToggle(
      forOwner: unknown,
      key: string,
      collapsed: boolean,
      clear: (key: string) => void
    ): void {
      resetFor(forOwner)
      if (collapsed) {
        pending.delete(key)
      } else if (keys === null) {
        pending.add(key)
      } else {
        keys.get(key)?.forEach(clear)
        keys.delete(key)
      }
    }
  }
}

export type WorkspaceViewSettings = {
  [
    Key in keyof FilterState as (typeof WORKSPACE_ROW_FILTER_UI_FIELDS)[Key]
  ]?: Key extends 'filterRepoIds'
    ? string[]
    : Key extends 'visibleHostIds'
      ? string[] | null
      : FilterState[Key]
} & Partial<
  Pick<
    PersistedUIState,
    | (typeof WORKSPACE_VIEW_UI_FIELDS)[number]
    // Written with the card properties only: whether they are a Card layout preset.
    | '_worktreeCardModeDefaulted'
  >
> & {
    acceptsHideSecondaryWorkspaces?: boolean
  }

export type MobileViewState = {
  groupBy: PersistedUIState['groupBy']
  secondaryWorkspaceFilterSupported?: boolean
  sortBy: PersistedUIState['sortBy']
  filters: FilterState
  collapsedGroups: readonly string[]
  workspaceStatuses: readonly WorkspaceStatusDefinition[]
  /** Null until the desktop's value is read; the served project list's order stands in. */
  projectOrderBy: ProjectOrderBy | null
  /** May hold a property a newer desktop added; it is carried back unchanged. */
  worktreeCardProperties: readonly WorktreeCardProperty[]
  agentActivityDisplayMode: AgentActivityDisplayMode
  // Null until ui.get arrives, preventing new-host other-client marks from hiding rows before their filter value.
  // Older desktops mark only rows their own filter hides.
  sharesOtherClientFilter: boolean | null
  /** Desktop settings, not UI state: read with settings.get; Card layout writes the first. */
  compactWorktreeCards: boolean
  newCardStyle: boolean
}

export const INITIAL_MOBILE_VIEW: MobileViewState = {
  groupBy: 'repo',
  sortBy: 'recent',
  filters: NO_WORKSPACE_ROW_FILTERS,
  collapsedGroups: [],
  workspaceStatuses: DEFAULT_WORKSPACE_STATUSES,
  projectOrderBy: null,
  worktreeCardProperties: DEFAULT_WORKTREE_CARD_PROPERTIES,
  agentActivityDisplayMode: 'compact',
  sharesOtherClientFilter: null,
  compactWorktreeCards: false,
  newCardStyle: false
}

// Patch only touched fields; compactWorktreeCards is written as a setting after host acceptance.
export type MobileViewPatch = Partial<
  Omit<
    MobileViewState,
    'filters' | 'sharesOtherClientFilter' | 'newCardStyle' | 'secondaryWorkspaceFilterSupported'
  >
> & {
  filters?: Partial<FilterState>
}

const GROUP_BY_VALUES: readonly string[] = WORKSPACE_GROUP_BY_CHOICES.map((choice) => choice.id)
const SORT_BY_VALUES: readonly string[] = WORKSPACE_SORT_BY_CHOICES.map((choice) => choice.id)

function isGroupBy(value: string | undefined): value is PersistedUIState['groupBy'] {
  return value !== undefined && GROUP_BY_VALUES.includes(value)
}

function normalizeCollapsedGroups(keys: readonly string[]): readonly string[] {
  if (!keys.some((key) => key.startsWith(LEGACY_MOBILE_LINEAGE_GROUP_PREFIX))) {
    return keys
  }
  const normalized = [...new Set(keys.map(normalizeLegacyMobileLineageGroupKey))]
  return normalized.length === keys.length && normalized.every((key, i) => key === keys[i])
    ? keys
    : normalized
}

/** A view remembered by an older build may hold a retired grouping (Host) or legacy lineage keys. */
export function withSupportedGroupBy(view: MobileViewState): MobileViewState {
  const groupBy = isGroupBy(view.groupBy) ? view.groupBy : INITIAL_MOBILE_VIEW.groupBy
  const collapsedGroups = normalizeCollapsedGroups(view.collapsedGroups)
  if (groupBy === view.groupBy && collapsedGroups === view.collapsedGroups) {
    return view
  }
  return { ...view, groupBy, collapsedGroups }
}

function isSortBy(value: string | undefined): value is PersistedUIState['sortBy'] {
  return value !== undefined && SORT_BY_VALUES.includes(value)
}

export function rowFiltersForView(view: MobileViewState): FilterState {
  return view.sharesOtherClientFilter === false
    ? { ...view.filters, hideWorkspacesFromOtherDevices: true }
    : view.filters
}

// Send only edited fields so stale mirrors cannot revert concurrent edits from other clients (STA-5781).
export function buildWorkspaceViewSettingsUpdate(
  patch: MobileViewPatch,
  next: MobileViewState,
  options: { cardLayoutPreset?: boolean } = {}
): WorkspaceViewSettings {
  const update: WorkspaceViewSettings = {}
  if ('groupBy' in patch) {
    update.groupBy = next.groupBy
  }
  if ('sortBy' in patch) {
    update.sortBy = next.sortBy
  }
  for (const key of WORKSPACE_ROW_FILTER_KEYS) {
    if (key === 'hideSecondaryWorkspaces' && next.secondaryWorkspaceFilterSupported !== true) {
      continue
    }
    if (patch.filters && key in patch.filters) {
      const value = next.filters[key]
      Object.assign(update, {
        [WORKSPACE_ROW_FILTER_UI_FIELDS[key]]: Array.isArray(value) ? [...value] : value
      })
    }
  }
  const hostIds = next.filters.visibleHostIds
  // An older desktop reads its legacy scope when the list is null, so "all" must be written too.
  if (patch.filters && 'visibleHostIds' in patch.filters && (hostIds?.length ?? 1) === 1) {
    update.workspaceHostScope = hostIds?.[0] ?? 'all'
  }
  if ('projectOrderBy' in patch && next.projectOrderBy) {
    update.projectOrderBy = next.projectOrderBy
  }
  if ('worktreeCardProperties' in patch) {
    update.worktreeCardProperties = [...next.worktreeCardProperties]
    // As the desktop's own edit: a hand-picked set is no longer a Card layout preset.
    update._worktreeCardModeDefaulted = options.cardLayoutPreset === true
  }
  if ('agentActivityDisplayMode' in patch) {
    update.agentActivityDisplayMode = next.agentActivityDisplayMode
  }
  if ('collapsedGroups' in patch) {
    update.collapsedGroups = [...next.collapsedGroups]
  }
  if ('workspaceStatuses' in patch) {
    update.workspaceStatuses = [...next.workspaceStatuses]
  }
  return update
}

// Preserve local values for fields absent from partial desktop state.
export function applyDesktopViewSettings(
  current: MobileViewState,
  settings: WorkspaceViewSettings
): MobileViewState {
  // Keep renderable status groups while desktop settings hydrate with an empty catalog.
  const workspaceStatuses = settings.workspaceStatuses
    ? withDefaultWorkspaceStatuses(settings.workspaceStatuses)
    : current.workspaceStatuses
  const filters: FilterState = { ...current.filters }
  for (const key of WORKSPACE_ROW_FILTER_KEYS) {
    const value = settings[WORKSPACE_ROW_FILTER_UI_FIELDS[key]]
    if (key !== 'visibleHostIds' && value !== undefined) {
      Object.assign(filters, { [key]: value })
    }
  }
  if (settings.acceptsHideSecondaryWorkspaces !== undefined) {
    filters.hideSecondaryWorkspaces =
      settings.acceptsHideSecondaryWorkspaces && settings.hideSecondaryWorkspaces === true
  }
  // As the desktop reads it: with no list saved, its legacy single-host scope still narrows.
  if (settings.visibleWorkspaceHostIds !== undefined || settings.workspaceHostScope !== undefined) {
    filters.visibleHostIds = resolveVisibleWorkspaceHostIds(
      settings.visibleWorkspaceHostIds,
      settings.workspaceHostScope
    )
  }
  return {
    groupBy: isGroupBy(settings.groupBy) ? settings.groupBy : current.groupBy,
    secondaryWorkspaceFilterSupported:
      settings.acceptsHideSecondaryWorkspaces ?? current.secondaryWorkspaceFilterSupported,
    sortBy: isSortBy(settings.sortBy) ? settings.sortBy : current.sortBy,
    filters,
    collapsedGroups: settings.collapsedGroups
      ? normalizeCollapsedGroups(settings.collapsedGroups)
      : current.collapsedGroups,
    workspaceStatuses,
    projectOrderBy: settings.projectOrderBy ?? current.projectOrderBy,
    worktreeCardProperties: settings.worktreeCardProperties ?? current.worktreeCardProperties,
    agentActivityDisplayMode: settings.agentActivityDisplayMode ?? current.agentActivityDisplayMode,
    // Each ui.get is the desktop's whole state, so the field's absence means it keeps the filter.
    sharesOtherClientFilter: settings.hideWorkspacesFromOtherDevices !== undefined,
    compactWorktreeCards: current.compactWorktreeCards,
    newCardStyle: current.newCardStyle
  }
}
