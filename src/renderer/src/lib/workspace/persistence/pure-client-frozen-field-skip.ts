// Skip debounced session persistence when a store field change touches only frozen pure-client runtime:* hosts.

import type { AppState } from '../../../store/types'
import {
  getRepoExecutionHostId,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { isWorktreeHostIdentity } from '../../../../../shared/worktree/host-qualified-identity'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { getFolderWorkspaceHostId } from '../../../../../shared/folder-workspaces/folder-workspace-host-id'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { readRecordChanges } from '../../../store/record-transitions/keyed-record-change-reads'
import type { Keyed } from '../../../store/record-transitions/keyed-record-transitions'
import {
  hasFrozenPureClientPartitions,
  isPureClientPartitionFrozenHost
} from '../../../runtime/web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import type { SessionRelevantField } from './workspace-session'
import {
  DEFAULT_TABS_APPLIED_KEYED_FIELD,
  LAST_VISITED_KEYED_FIELD
} from './workspace-session-keyed-scopes'
import { TERMINAL_TITLE_SCOPE, UNIFIED_TITLE_SCOPE } from './workspace-session-title-partitions'

function isWorktreeKeyedField(field: SessionRelevantField): boolean {
  return (
    field.endsWith('ByWorktree') ||
    field === LAST_VISITED_KEYED_FIELD ||
    field === DEFAULT_TABS_APPLIED_KEYED_FIELD
  )
}

const repoHostCache = new WeakMap<AppState['repos'], ReadonlyMap<string, ExecutionHostId | null>>()
const tabWorktreeCache = new WeakMap<Record<string, unknown>, ReadonlyMap<string, string>>()

function worktreeByTabId(
  buckets: Record<string, unknown> | null | undefined
): ReadonlyMap<string, string> | null {
  if (!buckets) {
    return null
  }
  let cached = tabWorktreeCache.get(buckets)
  if (!cached) {
    const map = new Map<string, string>()
    for (const [worktreeId, tabs] of Object.entries(buckets)) {
      if (!Array.isArray(tabs)) {
        continue
      }
      for (const tab of tabs) {
        if (isRecord(tab) && typeof tab.id === 'string') {
          map.set(tab.id, worktreeId)
        }
      }
    }
    cached = map
    tabWorktreeCache.set(buckets, cached)
  }
  return cached
}

function runtimeHostByRepoId(
  repos: AppState['repos']
): ReadonlyMap<string, ExecutionHostId | null> {
  let cached = repoHostCache.get(repos)
  if (!cached) {
    const map = new Map<string, ExecutionHostId | null>()
    for (const repo of repos) {
      const hostId = getRepoExecutionHostId(repo)
      const existing = map.get(repo.id)
      // Repo IDs can collide across hosts; ambiguous repo-only owners must not mark local worktrees frozen.
      map.set(repo.id, existing === undefined ? hostId : existing === hostId ? hostId : null)
    }
    cached = map
    repoHostCache.set(repos, cached)
  }
  return cached
}

function isFrozenPureClientKey(
  field: SessionRelevantField,
  key: string,
  state: AppState,
  runtimeRepos: ReadonlyMap<string, ExecutionHostId | null>
): boolean {
  if (field === LAST_VISITED_KEYED_FIELD && isWorktreeHostIdentity(key)) {
    const hostId = parseExecutionHostId(key.slice(0, key.indexOf('|')))?.id
    return hostId !== undefined && isPureClientPartitionFrozenHost(hostId)
  }
  const sep = key.indexOf('::')
  if (sep > 0) {
    const hostId = runtimeRepos.get(key.slice(0, sep))
    if (hostId) {
      return isPureClientPartitionFrozenHost(hostId)
    }
  }
  const scope = parseWorkspaceKey(key)
  if (scope?.type === 'folder') {
    const folder = selectFolderWorkspaces(state).find(
      (entry) => entry.id === scope.folderWorkspaceId
    )
    if (folder) {
      return isPureClientPartitionFrozenHost(getFolderWorkspaceHostId(folder, state.projectGroups))
    }
  }
  const restored = state.restoredRuntimeHostIdByWorkspaceSessionKey?.[key]
  return restored !== undefined && isPureClientPartitionFrozenHost(restored)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function collectChangedKeys(
  prevRec: Record<string, unknown>,
  nextRec: Record<string, unknown>,
  prevSource?: Keyed | null,
  nextSource?: Keyed | null
): Iterable<string> | null {
  if (prevSource && nextSource) {
    const addressed = readRecordChanges(nextSource, prevSource)
    if (addressed?.kind === 'addressed') {
      return addressed.keys
    }
  }
  const addressed = readRecordChanges(nextRec, prevRec)
  if (addressed?.kind === 'addressed') {
    return addressed.keys
  }
  const keys = new Set<string>()
  for (const key of Object.keys(nextRec)) {
    if (prevRec[key] !== nextRec[key]) {
      keys.add(key)
    }
  }
  for (const key of Object.keys(prevRec)) {
    if (!(key in nextRec)) {
      keys.add(key)
    }
  }
  return keys
}

function tabIdBelongsToFrozenPureClient(
  tabId: string,
  state: AppState,
  currentTabs: Record<string, unknown> | null,
  prevTabs: Record<string, unknown> | null,
  runtimeRepos: ReadonlyMap<string, ExecutionHostId | null>
): boolean {
  const worktreeId =
    worktreeByTabId(currentTabs)?.get(tabId) ?? worktreeByTabId(prevTabs)?.get(tabId)
  return worktreeId !== undefined
    ? isFrozenPureClientKey(TERMINAL_TITLE_SCOPE, worktreeId, state, runtimeRepos)
    : false
}

/** True when every changed entry in `field` belongs to a frozen pure-client runtime:* host. */
export function isFrozenPureClientOnlyFieldChange(args: {
  field: SessionRelevantField
  prevFields: Readonly<Record<string, unknown>> | null
  nextFields: Readonly<Record<string, unknown>>
  prevTabsSource: Keyed | null
  tabsSource: Keyed
  prevUnifiedTabsSource: Keyed | null
  unifiedTabsSource: Keyed
  state: AppState
}): boolean {
  if (!hasFrozenPureClientPartitions() || !args.prevFields) {
    return false
  }
  const { field, prevFields, nextFields, state } = args
  const isTabKeyed = field.endsWith('ByTabId')
  if (!isWorktreeKeyedField(field) && !isTabKeyed) {
    return false
  }
  const prevVal = prevFields[field]
  const nextVal = nextFields[field]
  if (!isRecord(prevVal) || !isRecord(nextVal)) {
    return false
  }
  const prevSource =
    field === TERMINAL_TITLE_SCOPE
      ? args.prevTabsSource
      : field === UNIFIED_TITLE_SCOPE
        ? args.prevUnifiedTabsSource
        : null
  const nextSource =
    field === TERMINAL_TITLE_SCOPE
      ? args.tabsSource
      : field === UNIFIED_TITLE_SCOPE
        ? args.unifiedTabsSource
        : null
  const changedKeys = collectChangedKeys(prevVal, nextVal, prevSource, nextSource)
  if (!changedKeys) {
    return false
  }
  const runtimeRepos = runtimeHostByRepoId(state.repos)
  let sawAny = false
  if (isTabKeyed) {
    const currentTabs = isRecord(args.tabsSource) ? args.tabsSource : null
    const prevTabs = isRecord(args.prevTabsSource) ? args.prevTabsSource : null
    for (const tabId of changedKeys) {
      sawAny = true
      if (!tabIdBelongsToFrozenPureClient(tabId, state, currentTabs, prevTabs, runtimeRepos)) {
        return false
      }
    }
    return sawAny
  }
  for (const key of changedKeys) {
    sawAny = true
    if (!isFrozenPureClientKey(field, key, state, runtimeRepos)) {
      return false
    }
  }
  return sawAny
}
