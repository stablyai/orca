import type { AppState } from '../../../store/types'
import { getIndexedRepoMap } from '@/store/repos/repository-catalog-index'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import {
  pruneLocalOnlyScrollbackForTab,
  pruneTerminalLayoutScrollbackForTab
} from '../../../../../shared/workspace-session/workspace-session-terminal-buffers'
import { ownWorkspaceEntries, ownWorkspaceValues } from '../ownership/own-workspace-entries'
import { readRecordChanges } from '../../../store/record-transitions/keyed-record-change-reads'
import type { WorkspaceSessionSnapshot } from './workspace-session'
import type { HostPersistenceState } from './workspace-session-host-entries-write'

const tabPtyIdByTabsCache = new WeakMap<AppState['tabsByWorktree'], Map<string, string | null>>()
const terminalTabMetaByTabsCache = new WeakMap<
  WorkspaceSessionSnapshot['tabsByWorktree'],
  Map<string, { worktreeId: string; ptyId: string | null }>
>()
const uniqueWorktreeByTabCache = new WeakMap<
  NonNullable<HostPersistenceState['tabsByWorktree']>,
  Map<string, string | null>
>()
const unifiedWorktreeByTabCache = new WeakMap<
  NonNullable<HostPersistenceState['unifiedTabsByWorktree']>,
  Map<string, string | null>
>()

function getTabPtyIdMap(tabsByWorktree: AppState['tabsByWorktree']): Map<string, string | null> {
  let cached = tabPtyIdByTabsCache.get(tabsByWorktree)
  if (!cached) {
    cached = new Map()
    for (const tabs of ownWorkspaceValues(tabsByWorktree)) {
      for (const tab of tabs) {
        cached.set(tab.id, tab.ptyId)
      }
    }
    tabPtyIdByTabsCache.set(tabsByWorktree, cached)
  }
  return cached
}

function getIndexedTerminalTabMeta(
  tabsByWorktree: WorkspaceSessionSnapshot['tabsByWorktree']
): Map<string, { worktreeId: string; ptyId: string | null }> {
  let cached = terminalTabMetaByTabsCache.get(tabsByWorktree)
  if (!cached) {
    cached = new Map()
    for (const [worktreeId, tabs] of ownWorkspaceEntries(tabsByWorktree)) {
      for (const tab of tabs) {
        cached.set(tab.id, { worktreeId, ptyId: tab.ptyId })
      }
    }
    terminalTabMetaByTabsCache.set(tabsByWorktree, cached)
  }
  return cached
}

function indexUniqueTabOwners(
  entries: Iterable<[string, readonly { id: string; worktreeId?: string }[]]>
): Map<string, string | null> {
  const byTab = new Map<string, string | null>()
  for (const [bucketKey, tabs] of entries) {
    for (const tab of tabs) {
      const owner = tab.worktreeId ?? bucketKey
      const existing = byTab.get(tab.id)
      if (existing === undefined) {
        byTab.set(tab.id, owner)
      } else if (existing !== owner) {
        byTab.set(tab.id, null)
      }
    }
  }
  return byTab
}

export function worktreeIdForTerminalLayoutTab(
  state: HostPersistenceState,
  tabId: string
): string | null | undefined {
  if (state.tabsByWorktree) {
    let byTab = uniqueWorktreeByTabCache.get(state.tabsByWorktree)
    if (!byTab) {
      byTab = indexUniqueTabOwners(ownWorkspaceEntries(state.tabsByWorktree))
      uniqueWorktreeByTabCache.set(state.tabsByWorktree, byTab)
    }
    if (byTab.has(tabId)) {
      return byTab.get(tabId)
    }
  }
  if (state.unifiedTabsByWorktree) {
    let byUnified = unifiedWorktreeByTabCache.get(state.unifiedTabsByWorktree)
    if (!byUnified) {
      byUnified = indexUniqueTabOwners(ownWorkspaceEntries(state.unifiedTabsByWorktree))
      unifiedWorktreeByTabCache.set(state.unifiedTabsByWorktree, byUnified)
    }
    if (byUnified.has(tabId)) {
      return byUnified.get(tabId)
    }
  }
  return undefined
}

export function buildKeyedTerminalLayoutEntries(
  snapshot: WorkspaceSessionSnapshot,
  tabIds: Iterable<string>
): {
  entries: Record<string, WorkspaceSessionSnapshot['terminalLayoutsByTabId'][string]>
  removals: string[]
} | null {
  const entries: Record<string, WorkspaceSessionSnapshot['terminalLayoutsByTabId'][string]> = {}
  const removals: string[] = []
  let tabMeta: Map<string, { worktreeId: string; ptyId: string | null }> | null = null
  let repoById: ReturnType<typeof getIndexedRepoMap> | null = null
  for (const tabId of tabIds) {
    if (!Object.hasOwn(snapshot.terminalLayoutsByTabId, tabId)) {
      if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
        return null
      }
      removals.push(tabId)
      continue
    }
    const layout = snapshot.terminalLayoutsByTabId[tabId]!
    if (!layout.buffersByLeafId && !layout.scrollbackRefsByLeafId) {
      entries[tabId] = layout
      continue
    }
    tabMeta ??= getIndexedTerminalTabMeta(snapshot.tabsByWorktree)
    repoById ??= getIndexedRepoMap(snapshot.repos)
    entries[tabId] = pruneTerminalLayoutScrollbackForTab(layout, tabMeta.get(tabId), repoById)
  }
  return { entries, removals }
}

export function buildKeyedLocalOnlyScrollbackChanges(
  snapshot: WorkspaceSessionSnapshot,
  tabIds: Iterable<string>
): {
  entries: Record<string, Record<string, string>>
  removals: string[]
} {
  const entries: Record<string, Record<string, string>> = {}
  const removals: string[] = []
  const localOnly = snapshot.localOnlyScrollbackByTabId
  if (!localOnly) {
    return { entries, removals }
  }
  let tabMeta: Map<string, { worktreeId: string; ptyId: string | null }> | null = null
  let repoById: ReturnType<typeof getIndexedRepoMap> | null = null
  for (const tabId of tabIds) {
    if (!Object.hasOwn(localOnly, tabId)) {
      continue
    }
    tabMeta ??= getIndexedTerminalTabMeta(snapshot.tabsByWorktree)
    repoById ??= getIndexedRepoMap(snapshot.repos)
    const pruned = pruneLocalOnlyScrollbackForTab(localOnly[tabId]!, tabMeta.get(tabId), repoById)
    if (pruned) {
      entries[tabId] = pruned
    } else {
      removals.push(tabId)
    }
  }
  return { entries, removals }
}

export function projectPtyIdsByTabIdForSession(
  prevSource: AppState['ptyIdsByTabId'] | null,
  prevProjected: AppState['ptyIdsByTabId'] | null,
  nextSource: AppState['ptyIdsByTabId']
): AppState['ptyIdsByTabId'] {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN || !prevSource || !prevProjected) {
    return nextSource
  }
  if (nextSource === prevSource) {
    return prevProjected
  }
  const changes = readRecordChanges(nextSource, prevSource)
  if (changes?.kind !== 'addressed') {
    return nextSource
  }
  // Session persistence only reads `(ptyIdsByTabId[tabId]?.length ?? 0) > 0`; pane splits/closes in an already-live tab keep that unchanged.
  for (const tabId of changes.keys) {
    if ((prevSource[tabId]?.length ?? 0) > 0 !== (nextSource[tabId]?.length ?? 0) > 0) {
      return nextSource
    }
  }
  return prevProjected
}

export function projectLastKnownRelayPtyIdForSession(
  prevSource: AppState['lastKnownRelayPtyIdByTabId'] | null,
  prevProjected: AppState['lastKnownRelayPtyIdByTabId'] | null,
  nextSource: AppState['lastKnownRelayPtyIdByTabId'],
  prevTabs: AppState['tabsByWorktree'] | null,
  nextTabs: AppState['tabsByWorktree'],
  nextPtyIds: AppState['ptyIdsByTabId']
): AppState['lastKnownRelayPtyIdByTabId'] {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN || !prevSource || !prevProjected || !prevTabs) {
    return nextSource
  }
  if (nextSource === prevSource) {
    return prevProjected
  }
  const changes = readRecordChanges(nextSource, prevSource)
  if (changes?.kind !== 'addressed') {
    return nextSource
  }
  // buildTerminalSessionData reads lastKnownRelayPtyIdByTabId only when `!tab.ptyId`.
  const prevTabPtyIds = getTabPtyIdMap(prevTabs)
  const nextTabPtyIds = getTabPtyIdMap(nextTabs)
  for (const tabId of changes.keys) {
    if (
      !prevTabPtyIds.get(tabId) ||
      !nextTabPtyIds.get(tabId) ||
      (nextPtyIds[tabId]?.length ?? 0) === 0
    ) {
      return nextSource
    }
  }
  return prevProjected
}
