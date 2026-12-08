// Diff two immutable WorkspaceSessionState snapshots to locate changed workspace keys for incremental saved-partition reloads.

import { structuralValuesEqual } from '../../../../shared/collections/structural-value-equality'
import {
  CARRIED_SESSION_FIELDS,
  FACT_SESSION_FIELDS,
  VIEW_SESSION_FIELDS
} from '../../../../shared/workspace-layout/persistence/workspace-layout-beside'
import {
  leafShareRef,
  rowShareRef,
  WORKSPACE_FIELDS,
  workspaceMembership
} from '../../../../shared/workspace-layout/persistence/workspace-layout-load-slice'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { PartitionRefs } from './deferred-partition-merge'

const WORKSPACE_MAP_FIELDS: ReadonlySet<string> = new Set<string>(WORKSPACE_FIELDS)

// workspace-layout-load-workspace.ts places orphan browser records into activeGroupIdByWorktree[key],
// so a view-only change to it must reload that workspace rather than skipping it as a pure view field.
const WORKSPACE_SCOPED_VIEW_FIELDS: ReadonlySet<string> = new Set(['activeGroupIdByWorktree'])

// Fields never projected into LoadedWorkspaceLayoutRead (records/legacy save metadata, partition-wide facts, and carried fields except remoteSessionIdsByTabId which subsumed-row resolution reads).
const READ_IGNORED_FIELDS: ReadonlySet<string> = new Set<string>([
  'terminalTopologyRevisionByRepoId',
  'closedTerminalPanesByPaneKey',
  'defaultTerminalTabsAppliedByWorktreeId',
  'clientHostedBrowserPagesByWorktree',
  ...FACT_SESSION_FIELDS,
  ...CARRIED_SESSION_FIELDS.filter((field) => field !== 'remoteSessionIdsByTabId')
])

const PURE_VIEW_FIELDS: ReadonlySet<string> = new Set<string>(
  VIEW_SESSION_FIELDS.filter((field) => !WORKSPACE_SCOPED_VIEW_FIELDS.has(field))
)

const MAX_DIFFED_WORKSPACES = 64

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function diffMapKeys(
  prevValue: unknown,
  nextValue: unknown,
  onKey: (key: string) => boolean
): boolean {
  const prevMap = isPlainRecord(prevValue) ? prevValue : undefined
  const nextMap = isPlainRecord(nextValue) ? nextValue : undefined
  if ((prevValue !== undefined && !prevMap) || (nextValue !== undefined && !nextMap)) {
    return false
  }
  const keysOf = (map: Record<string, unknown> | undefined) => (map ? Object.keys(map) : [])
  for (const key of keysOf(nextMap)) {
    if (!prevMap || !Object.hasOwn(prevMap, key) || prevMap[key] !== nextMap![key]) {
      if (!onKey(key)) {
        return false
      }
    }
  }
  for (const key of keysOf(prevMap)) {
    if (!nextMap || !Object.hasOwn(nextMap, key)) {
      if (!onKey(key)) {
        return false
      }
    }
  }
  return true
}

function hasOrphanBrowserTab(session: WorkspaceSessionState, key: string): boolean {
  const browserTabs = session.browserTabsByWorktree?.[key]
  if (!browserTabs || browserTabs.length === 0) {
    return false
  }
  const unified = session.unifiedTabs?.[key]
  if (!unified || unified.length === 0) {
    return true
  }
  const seenIds = new Set<string>()
  const placed = new Set<string>()
  for (const tab of unified) {
    if (seenIds.has(tab.id)) {
      continue
    }
    seenIds.add(tab.id)
    if (tab.contentType === 'browser') {
      placed.add(tab.entityId)
    }
  }
  return browserTabs.some((tab) => !placed.has(tab.id))
}

export type PartitionSessionDiff = {
  written: Set<string>
  viewOnlyKeys: string[]
}

/** Workspace keys whose records changed between two immutable sessions; null if any non-workspace/non-view field changed or too many workspaces differ. */
export function diffChangedWorkspaces(
  previous: WorkspaceSessionState,
  next: WorkspaceSessionState,
  previousRefs: PartitionRefs
): Set<string> | null {
  const diff = diffChangedPartitionWorkspaces(previous, next, previousRefs)
  if (!diff) {
    return null
  }
  if (diff.viewOnlyKeys.length === 0) {
    return diff.written
  }
  if (diff.written.size + diff.viewOnlyKeys.length > MAX_DIFFED_WORKSPACES) {
    return null
  }
  const combined = new Set(diff.written)
  for (const key of diff.viewOnlyKeys) {
    combined.add(key)
  }
  return combined
}

/** Separate layout-affecting workspace diffs from pure `activeGroupIdByWorktree` view-only changes (no orphan browser tabs). */
export function diffChangedPartitionWorkspaces(
  previous: WorkspaceSessionState,
  next: WorkspaceSessionState,
  previousRefs: PartitionRefs
): PartitionSessionDiff | null {
  const prevRecord: Record<string, unknown> = previous
  const nextRecord: Record<string, unknown> = next
  const written = new Set<string>()
  const viewOnlyKeys: string[] = []
  const changedLayoutTabIds: string[] = []
  const changedPaneKeys: string[] = []
  const fields = new Set([...Object.keys(prevRecord), ...Object.keys(nextRecord)])

  for (const field of fields) {
    const prevValue = prevRecord[field]
    const nextValue = nextRecord[field]
    if (prevValue === nextValue || PURE_VIEW_FIELDS.has(field) || READ_IGNORED_FIELDS.has(field)) {
      continue
    }
    if (field === 'remoteSessionIdsByTabId') {
      const prevEmpty =
        prevValue === undefined || (isPlainRecord(prevValue) && Object.keys(prevValue).length === 0)
      const nextEmpty =
        nextValue === undefined || (isPlainRecord(nextValue) && Object.keys(nextValue).length === 0)
      if ((prevEmpty && nextEmpty) || structuralValuesEqual(prevValue, nextValue)) {
        continue
      }
      return null
    }
    if (field === 'terminalLayoutsByTabId') {
      if (
        !diffMapKeys(prevValue, nextValue, (tabId) => {
          changedLayoutTabIds.push(tabId)
          return changedLayoutTabIds.length <= MAX_DIFFED_WORKSPACES
        })
      ) {
        return null
      }
      continue
    }
    if (
      field === 'terminalPtyIncarnationsByPaneKey' ||
      field === 'sleepingAgentSessionsByPaneKey'
    ) {
      if (
        !diffMapKeys(prevValue, nextValue, (paneKey) => {
          changedPaneKeys.push(paneKey)
          return changedPaneKeys.length <= MAX_DIFFED_WORKSPACES
        })
      ) {
        return null
      }
      continue
    }
    const isWorkspaceView = WORKSPACE_SCOPED_VIEW_FIELDS.has(field)
    if (!WORKSPACE_MAP_FIELDS.has(field) && !isWorkspaceView) {
      return null
    }
    const ok = diffMapKeys(prevValue, nextValue, (key) => {
      if (isWorkspaceView) {
        if (!previousRefs.rank.has(key) && workspaceMembership(next, key) === 0) {
          return true
        }
        if (!hasOrphanBrowserTab(previous, key) && !hasOrphanBrowserTab(next, key)) {
          viewOnlyKeys.push(key)
          return true
        }
      }
      written.add(key)
      return written.size <= MAX_DIFFED_WORKSPACES
    })
    if (!ok) {
      return null
    }
  }

  const writtenHasRow = (tabId: string): boolean => {
    for (const wsKey of written) {
      if (next.tabsByWorktree?.[wsKey]?.some((row) => row.id === tabId)) {
        return true
      }
    }
    return false
  }
  for (const tabId of changedLayoutTabIds) {
    const holders = previousRefs.byKey.keysFor(rowShareRef(tabId))
    for (const key of holders) {
      written.add(key)
      if (written.size > MAX_DIFFED_WORKSPACES) {
        return null
      }
    }
    if (holders.size === 0 && !writtenHasRow(tabId)) {
      return null
    }
  }
  for (const paneKey of changedPaneKeys) {
    const sep = paneKey.lastIndexOf(':')
    if (sep <= 0 || sep >= paneKey.length - 1) {
      return null
    }
    const tabId = paneKey.slice(0, sep)
    const leafId = paneKey.slice(sep + 1)
    let matched = false
    for (const ref of [rowShareRef(tabId), leafShareRef(leafId)]) {
      for (const key of previousRefs.byKey.keysFor(ref)) {
        matched = true
        written.add(key)
        if (written.size > MAX_DIFFED_WORKSPACES) {
          return null
        }
      }
    }
    if (!matched && !writtenHasRow(tabId)) {
      return null
    }
  }
  return { written, viewOnlyKeys }
}
