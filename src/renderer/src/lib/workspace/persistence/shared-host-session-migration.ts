// Idempotent local-profile migration for separating shared-host folder ids (`shared~<shareId>~<raw>`):
// - On `runtime:shared-bot-<shareId>` partitions, renames legacy raw `folder:<raw>` keys (scoped wins on conflict).
// - On non-shared partitions, scrubs leftover `runtime:shared-bot-*`-stamped tabs/files/terminals from raw folder buckets.
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { WorkspaceSessionState } from '../../../../../shared/workspace-session/workspace-session-state-types'
import {
  isSharedFolderWorkspaceId,
  scopeSharedFolderWorkspaceKey,
  shareIdOfSharedHostEnvironment,
  shareIdOfSharedHostId
} from '../../../../../shared/workspace/identity/shared-folder-workspace-id'
import {
  composeWorktreeHostIdentity,
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity,
  isWorktreeHostIdentity
} from '../../../../../shared/worktree/host-qualified-identity'
import {
  isWorkspaceKey,
  parseWorkspaceKey
} from '../../../../../shared/workspace/identity/workspace-scope'
import { getRemoteRuntimePtyEnvironmentId } from '../../../runtime/hosted-terminals/identity/remote-runtime-pty-owner'

const KEYED_MAP_FIELDS = [
  'tabsByWorktree',
  'openFilesByWorktree',
  'activeFileIdByWorktree',
  'activeBrowserTabIdByWorktree',
  'activeTabTypeByWorktree',
  'activeTabIdByWorktree',
  'browserTabsByWorktree',
  'clientHostedBrowserPagesByWorktree',
  'unifiedTabs',
  'tabGroups',
  'tabGroupLayouts',
  'activeGroupIdByWorktree',
  'lastVisitedAtByWorktreeId',
  'defaultTerminalTabsAppliedByWorktreeId',
  'tabListChangedAtByWorktree'
] as const satisfies readonly (keyof WorkspaceSessionState)[]

const ITEM_ARRAY_FIELDS = new Set<string>([
  'tabsByWorktree',
  'openFilesByWorktree',
  'browserTabsByWorktree',
  'unifiedTabs',
  'tabGroups'
])
const NESTED_FIELDS = [
  'browserPagesByWorkspace',
  'sleepingAgentSessionsByPaneKey',
  'terminalSurfaceTombstonesByPaneKey'
] as const

const scopeKey = (shareId: string, key: string): string => {
  if (!isWorktreeHostIdentity(key)) {
    return scopeSharedFolderWorkspaceKey(shareId, key)
  }
  const hostId = getExecutionHostIdFromWorktreeHostIdentity(key)
  const wt = getWorktreeIdFromHostIdentity(key)
  const scoped = scopeSharedFolderWorkspaceKey(shareId, wt)
  return hostId && scoped !== wt ? composeWorktreeHostIdentity(hostId, scoped) : key
}

const isRawFolderKey = (key: string): boolean => {
  const scope = parseWorkspaceKey(key)
  return scope?.type === 'folder' && !isSharedFolderWorkspaceId(scope.folderWorkspaceId)
}

const rewriteWt = <T>(item: T, nextWt: string): T =>
  typeof item === 'object' &&
  item !== null &&
  'worktreeId' in item &&
  typeof item.worktreeId === 'string' &&
  item.worktreeId !== nextWt
    ? { ...item, worktreeId: nextWt }
    : item

const mapChanged = <T>(items: T[], fn: (item: T) => T): T[] => {
  const next = items.map(fn)
  return next.some((v, i) => v !== items[i]) ? next : items
}

function migrateSharePartition(
  shareId: string,
  slice: WorkspaceSessionState
): WorkspaceSessionState {
  let patch: Record<string, unknown> | null = null
  const set = (field: string, value: unknown): void => {
    patch ??= { ...slice }
    patch[field] = value
  }
  const nextWt = slice.activeWorktreeId
    ? scopeSharedFolderWorkspaceKey(shareId, slice.activeWorktreeId)
    : slice.activeWorktreeId
  if (nextWt !== slice.activeWorktreeId) {
    set('activeWorktreeId', nextWt)
  }
  const nextKey = slice.activeWorkspaceKey
    ? scopeSharedFolderWorkspaceKey(shareId, slice.activeWorkspaceKey)
    : slice.activeWorkspaceKey
  if (nextKey !== slice.activeWorkspaceKey && (!nextKey || isWorkspaceKey(nextKey))) {
    set('activeWorkspaceKey', nextKey)
  }
  if (slice.activeWorktreeIdsOnShutdown) {
    const prev = slice.activeWorktreeIdsOnShutdown
    const next = [...new Set(prev.map((id) => scopeKey(shareId, id)))]
    if (next.length !== prev.length || next.some((id, i) => id !== prev[i])) {
      set('activeWorktreeIdsOnShutdown', next)
    }
  }
  for (const field of KEYED_MAP_FIELDS) {
    const record = slice[field]
    if (!record || typeof record !== 'object' || Array.isArray(record)) {
      continue
    }
    let changed = false
    const next: Record<string, unknown> = {}
    const rewriteItems = ITEM_ARRAY_FIELDS.has(field)
    for (const [key, value] of Object.entries(record)) {
      const target = scopeKey(shareId, key)
      // Scoped entries win over legacy raw entries when both exist in the same share partition.
      if (target !== key && Object.hasOwn(record, target)) {
        changed = true
        continue
      }
      const nextVal =
        rewriteItems && Array.isArray(value)
          ? mapChanged(value, (item: unknown) => rewriteWt(item, target))
          : value
      changed ||= target !== key || nextVal !== value
      next[target] = nextVal
    }
    if (changed) {
      set(field, next)
    }
  }
  for (const field of NESTED_FIELDS) {
    const record = slice[field]
    if (!record) {
      continue
    }
    let changed = false
    const next: Record<string, unknown> = {}
    const rewrite = (item: { worktreeId: string }) =>
      rewriteWt(item, scopeSharedFolderWorkspaceKey(shareId, item.worktreeId))
    for (const [key, value] of Object.entries(record)) {
      const nextVal = Array.isArray(value) ? mapChanged(value, rewrite) : rewrite(value)
      changed ||= nextVal !== value
      next[key] = nextVal
    }
    if (changed) {
      set(field, next)
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: patch clones WorkspaceSessionState with type-preserving field rewrites.
  return (patch as WorkspaceSessionState | null) ?? slice
}

function scrubSharedTabsFromNonSharePartition(slice: WorkspaceSessionState): WorkspaceSessionState {
  const scrubbed = new Set<string>()
  const filterFolders = <T>(
    record: Record<string, T[]> | undefined,
    isShared: (item: T) => boolean,
    idOf?: (item: T) => string
  ): [Record<string, T[]> | undefined, boolean] => {
    if (!record) {
      return [record, false]
    }
    let changed = false
    const next: Record<string, T[]> = {}
    for (const [key, items] of Object.entries(record)) {
      const raw = isRawFolderKey(key)
      const kept = raw
        ? items.filter((item) => {
            if (!isShared(item)) {
              return true
            }
            if (idOf) {
              scrubbed.add(idOf(item))
            }
            return false
          })
        : items
      changed ||= kept.length !== items.length
      if (kept.length > 0 || !raw) {
        next[key] = kept
      }
    }
    return changed ? [next, true] : [record, false]
  }
  const [unified, uChanged] = filterFolders(
    slice.unifiedTabs,
    (tab) => shareIdOfSharedHostId(tab.executionHostId) !== null,
    (tab) => tab.id
  )
  const [terminals, tChanged] = filterFolders(
    slice.tabsByWorktree,
    (tab) =>
      shareIdOfSharedHostEnvironment(
        tab.ptyId ? getRemoteRuntimePtyEnvironmentId(tab.ptyId) : null
      ) !== null,
    (tab) => tab.id
  )
  const [files, fChanged] = filterFolders(
    slice.openFilesByWorktree,
    (file) => shareIdOfSharedHostEnvironment(file.runtimeEnvironmentId) !== null
  )
  if (!uChanged && !tChanged && !fChanged) {
    return slice
  }
  const hasScrubbed = scrubbed.size > 0
  const tabGroups =
    slice.tabGroups && hasScrubbed
      ? Object.fromEntries(
          Object.entries(slice.tabGroups).map(([k, groups]) => [
            k,
            isRawFolderKey(k)
              ? groups.map((g) => {
                  const tabOrder = g.tabOrder.filter((id) => !scrubbed.has(id))
                  const activeTabId =
                    g.activeTabId && scrubbed.has(g.activeTabId)
                      ? (tabOrder[0] ?? null)
                      : g.activeTabId
                  return tabOrder.length === g.tabOrder.length && activeTabId === g.activeTabId
                    ? g
                    : { ...g, tabOrder, activeTabId }
                })
              : groups
          ])
        )
      : slice.tabGroups
  const activeTabIdByWorktree =
    slice.activeTabIdByWorktree && hasScrubbed
      ? Object.fromEntries(
          Object.entries(slice.activeTabIdByWorktree).map(([k, id]) => [
            k,
            id && scrubbed.has(id) ? null : id
          ])
        )
      : slice.activeTabIdByWorktree
  return {
    ...slice,
    activeTabId: slice.activeTabId && scrubbed.has(slice.activeTabId) ? null : slice.activeTabId,
    tabsByWorktree: terminals ?? slice.tabsByWorktree,
    openFilesByWorktree: files,
    unifiedTabs: unified,
    tabGroups,
    activeTabIdByWorktree
  }
}

/** Normalizes one persisted host session slice on read (idempotent, local profile only). */
export function normalizeSessionSliceForSharedHostSeparation(
  hostId: ExecutionHostId,
  slice: WorkspaceSessionState
): WorkspaceSessionState {
  const shareId = shareIdOfSharedHostId(hostId)
  return shareId
    ? migrateSharePartition(shareId, slice)
    : scrubSharedTabsFromNonSharePartition(slice)
}
