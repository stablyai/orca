import type {
  PersistedMobileClientTabSelection,
  PersistedMobileClientTabSelections
} from '../../../../shared/orca-profiles/persisted-state-types'
import { isTeammateViewDevice } from '../../../bots/team-share/teammate-view-caller'
import type { StoredClientSessionTabSelection } from './client-session-tab-closed-selection'
import { emptyClientSessionTabSelection } from './client-session-tab-selection-projection'

function normalizeClientSessionTabSelection(
  raw: unknown
): PersistedMobileClientTabSelection | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return null
  }
  const candidate = raw as Partial<PersistedMobileClientTabSelection>
  const activeTabId = typeof candidate.activeTabId === 'string' ? candidate.activeTabId : null
  const activeGroupId = typeof candidate.activeGroupId === 'string' ? candidate.activeGroupId : null
  const activeTabIdByGroupId: Record<string, string> = {}
  if (
    typeof candidate.activeTabIdByGroupId === 'object' &&
    candidate.activeTabIdByGroupId &&
    !Array.isArray(candidate.activeTabIdByGroupId)
  ) {
    for (const [groupId, tabId] of Object.entries(candidate.activeTabIdByGroupId)) {
      if (typeof tabId === 'string') {
        activeTabIdByGroupId[groupId] = tabId
      }
    }
  }
  const exposedOnly = candidate.exposedOnly === true
  if (
    !exposedOnly &&
    !activeTabId &&
    !activeGroupId &&
    Object.keys(activeTabIdByGroupId).length === 0
  ) {
    return null
  }
  const recentTabIds = Array.isArray(candidate.recentTabIds)
    ? candidate.recentTabIds.filter((tabId): tabId is string => typeof tabId === 'string')
    : []
  return {
    activeTabId,
    activeGroupId,
    activeTabIdByGroupId,
    ...(recentTabIds.length > 0 ? { recentTabIds } : {}),
    ...(exposedOnly ? { exposedOnly: true as const } : {})
  }
}

// Malformed disk/remote payloads must degrade to no selection without throwing.
export function normalizePersistedMobileClientTabSelections(
  raw: unknown
): PersistedMobileClientTabSelections {
  const normalized: PersistedMobileClientTabSelections = {}
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return normalized
  }
  for (const [clientNavigationId, selectionsByWorktree] of Object.entries(raw)) {
    if (
      typeof selectionsByWorktree !== 'object' ||
      selectionsByWorktree === null ||
      Array.isArray(selectionsByWorktree)
    ) {
      continue
    }
    const entries: Record<string, PersistedMobileClientTabSelection> = {}
    for (const [worktreeId, selection] of Object.entries(selectionsByWorktree)) {
      const normalizedSelection = normalizeClientSessionTabSelection(selection)
      if (normalizedSelection) {
        entries[worktreeId] = normalizedSelection
      }
    }
    if (Object.keys(entries).length > 0) {
      normalized[clientNavigationId] = entries
    }
  }
  return normalized
}

export function serializeClientSessionTabSelections(
  statesByClient: ReadonlyMap<string, ReadonlyMap<string, StoredClientSessionTabSelection>>
): PersistedMobileClientTabSelections {
  const persisted: PersistedMobileClientTabSelections = {}
  for (const [clientNavigationId, statesByWorktree] of statesByClient) {
    // A view's picks die with it: a restart reopens the owner's own workspace.
    if (isTeammateViewDevice(clientNavigationId)) {
      continue
    }
    const entries: Record<string, PersistedMobileClientTabSelection> = {}
    for (const [worktreeId, state] of statesByWorktree) {
      // An exposure is kept too: the phone may hold a draft for this workspace across a host restart.
      entries[worktreeId] = state.shouldPersist
        ? state.selection
        : { ...emptyClientSessionTabSelection(), exposedOnly: true }
    }
    if (Object.keys(entries).length > 0) {
      persisted[clientNavigationId] = entries
    }
  }
  return persisted
}

export function hydrateClientSessionTabSelections(
  persisted: PersistedMobileClientTabSelections,
  getStatesByWorktree: (clientNavigationId: string) => Map<string, StoredClientSessionTabSelection>,
  onHydratedWorktree: (clientNavigationId: string, worktreeId: string) => void
): void {
  for (const [clientNavigationId, selectionsByWorktree] of Object.entries(
    normalizePersistedMobileClientTabSelections(persisted)
  )) {
    const statesByWorktree = getStatesByWorktree(clientNavigationId)
    for (const [worktreeId, selection] of Object.entries(selectionsByWorktree)) {
      const { exposedOnly, ...picked } = selection
      statesByWorktree.set(worktreeId, {
        selection: exposedOnly ? emptyClientSessionTabSelection() : picked,
        revision: 0,
        shouldPersist: !exposedOnly,
        closedTabIds: new Set()
      })
      onHydratedWorktree(clientNavigationId, worktreeId)
    }
  }
}

function mergeClosedTabIds(
  primary: ReadonlySet<string>,
  secondary: ReadonlySet<string>,
  activeTabId: string | null
): ReadonlySet<string> {
  if (secondary.size === 0) {
    return primary
  }
  const merged = new Set(primary)
  for (const tabId of secondary) {
    if (tabId !== activeTabId) {
      merged.add(tabId)
    }
  }
  return merged
}

export function migrateClientSessionTabWorktree(
  statesByClient: ReadonlyMap<string, Map<string, StoredClientSessionTabSelection>>,
  oldWorktreeId: string,
  newWorktreeId: string,
  onMigrated: (clientNavigationId: string, state: StoredClientSessionTabSelection) => void
): boolean {
  let changed = false
  for (const [clientNavigationId, statesByWorktree] of statesByClient) {
    const state = statesByWorktree.get(oldWorktreeId)
    if (!state) {
      continue
    }
    const existing = statesByWorktree.get(newWorktreeId)
    let next: StoredClientSessionTabSelection
    if (!existing) {
      next = state
    } else {
      // Explicit picks beat unpicked projections; break ties by newer revision, then canonical key.
      const preferOld =
        state.shouldPersist !== existing.shouldPersist
          ? state.shouldPersist
          : state.revision > existing.revision
      const winner = preferOld ? state : existing
      const loser = preferOld ? existing : state
      next = {
        ...winner,
        revision: Math.max(existing.revision, state.revision),
        closedTabIds: mergeClosedTabIds(
          winner.closedTabIds,
          loser.closedTabIds,
          winner.selection.activeTabId
        )
      }
    }
    statesByWorktree.set(newWorktreeId, next)
    statesByWorktree.delete(oldWorktreeId)
    onMigrated(clientNavigationId, next)
    changed = true
  }
  return changed
}

export function forgetClientSessionTabWorktree(
  statesByClient: Map<string, Map<string, StoredClientSessionTabSelection>>,
  worktreeId: string,
  sees: (clientNavigationId: string) => boolean,
  onForgotten: (clientNavigationId: string) => void
): boolean {
  let changed = false
  for (const [clientNavigationId, statesByWorktree] of statesByClient) {
    if (!sees(clientNavigationId)) {
      continue
    }
    const state = statesByWorktree.get(worktreeId)
    changed = Boolean(state) || changed
    statesByWorktree.delete(worktreeId)
    onForgotten(clientNavigationId)
    if (statesByWorktree.size === 0) {
      statesByClient.delete(clientNavigationId)
    }
  }
  return changed
}

export function forgetClientSessionTabClient(
  statesByClient: Map<string, Map<string, StoredClientSessionTabSelection>>,
  clientNavigationId: string
): boolean {
  // Every stored state is persisted, exposures included.
  return statesByClient.delete(clientNavigationId)
}
