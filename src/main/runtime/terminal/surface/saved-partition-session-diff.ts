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
  workspaceMembership,
  worktreeShareRef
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

export function hasOrphanBrowserTab(session: WorkspaceSessionState, key: string): boolean {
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
  const changedRemoteSessionRefs: string[] = []
  const changedClosedWorktreeRefs: string[] = []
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
      const prevMap = isPlainRecord(prevValue) ? prevValue : undefined
      const nextMap = isPlainRecord(nextValue) ? nextValue : undefined
      if (
        !diffMapKeys(prevValue, nextValue, (tabId) => {
          changedRemoteSessionRefs.push(rowShareRef(tabId))
          const prevPty = prevMap?.[tabId]
          const nextPty = nextMap?.[tabId]
          if (typeof prevPty === 'string' && prevPty.length > 0) {
            changedRemoteSessionRefs.push(`pty:${prevPty}`)
          }
          if (typeof nextPty === 'string' && nextPty.length > 0) {
            changedRemoteSessionRefs.push(`pty:${nextPty}`)
          }
          return changedRemoteSessionRefs.length <= MAX_DIFFED_WORKSPACES * 3
        })
      ) {
        return null
      }
      continue
    }
    if (field === 'closedTerminalTabTombstonesByTabId') {
      const prevMap = isPlainRecord(prevValue) ? prevValue : undefined
      const nextMap = isPlainRecord(nextValue) ? nextValue : undefined
      if (
        !diffMapKeys(prevValue, nextValue, (tabId) => {
          const prevEntry = prevMap?.[tabId]
          const nextEntry = nextMap?.[tabId]
          if (isPlainRecord(prevEntry) && typeof prevEntry.worktreeId === 'string') {
            changedClosedWorktreeRefs.push(worktreeShareRef(prevEntry.worktreeId))
          }
          if (isPlainRecord(nextEntry) && typeof nextEntry.worktreeId === 'string') {
            changedClosedWorktreeRefs.push(worktreeShareRef(nextEntry.worktreeId))
          }
          return changedClosedWorktreeRefs.length <= MAX_DIFFED_WORKSPACES * 2
        })
      ) {
        return null
      }
      continue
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

  for (const ref of changedRemoteSessionRefs) {
    for (const key of previousRefs.byKey.keysFor(ref)) {
      written.add(key)
      if (written.size > MAX_DIFFED_WORKSPACES) {
        return null
      }
    }
  }
  for (const ref of changedClosedWorktreeRefs) {
    for (const key of previousRefs.byKey.keysFor(ref)) {
      written.add(key)
      if (written.size > MAX_DIFFED_WORKSPACES) {
        return null
      }
    }
  }
  for (const tabId of changedLayoutTabIds) {
    for (const key of previousRefs.byKey.keysFor(rowShareRef(tabId))) {
      written.add(key)
      if (written.size > MAX_DIFFED_WORKSPACES) {
        return null
      }
    }
  }
  for (const paneKey of changedPaneKeys) {
    const sep = paneKey.lastIndexOf(':')
    if (sep <= 0 || sep >= paneKey.length - 1) {
      return null
    }
    const tabId = paneKey.slice(0, sep)
    const leafId = paneKey.slice(sep + 1)
    for (const ref of [rowShareRef(tabId), leafShareRef(leafId)]) {
      for (const key of previousRefs.byKey.keysFor(ref)) {
        written.add(key)
        if (written.size > MAX_DIFFED_WORKSPACES) {
          return null
        }
      }
    }
  }
  return { written, viewOnlyKeys }
}
