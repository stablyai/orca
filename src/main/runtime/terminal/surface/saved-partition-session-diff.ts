// Diff two immutable WorkspaceSessionState snapshots to locate changed workspace keys for incremental saved-partition reloads.

import { structuralValuesEqual } from '#shared/collections/structural-value-equality'
import {
  CARRIED_SESSION_FIELDS,
  FACT_SESSION_FIELDS,
  VIEW_SESSION_FIELDS
} from '#shared/workspace-layout/persistence/workspace-layout-beside'
import {
  leafShareRef,
  rowShareRef,
  WORKSPACE_FIELDS,
  workspaceMembership,
  worktreeShareRef
} from '#shared/workspace-layout/persistence/workspace-layout-load-slice'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import type { PartitionRefs } from './deferred-partition-merge'
import { isPlainRecord } from '#shared/validation/plain-record'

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
    if (
      (!prevMap || !Object.hasOwn(prevMap, key) || prevMap[key] !== nextMap![key]) &&
      !onKey(key)
    ) {
      return false
    }
  }
  for (const key of keysOf(prevMap)) {
    if ((!nextMap || !Object.hasOwn(nextMap, key)) && !onKey(key)) {
      return false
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

function isEmptyMap(value: unknown): boolean {
  return value === undefined || (isPlainRecord(value) && Object.keys(value).length === 0)
}

/** The rows and PTYs of the remote sessions that changed; null when the map cannot be diffed. */
function refsOfChangedRemoteSessions(prevValue: unknown, nextValue: unknown): string[] | null {
  const refs: string[] = []
  const prevEmpty = isEmptyMap(prevValue)
  const nextEmpty = isEmptyMap(nextValue)
  if ((prevEmpty && nextEmpty) || structuralValuesEqual(prevValue, nextValue)) {
    return refs
  }
  const prevMap = isPlainRecord(prevValue) ? prevValue : undefined
  const nextMap = isPlainRecord(nextValue) ? nextValue : undefined
  const addPtyRef = (ptyId: unknown): void => {
    if (typeof ptyId === 'string' && ptyId.length > 0) {
      refs.push(`pty:${ptyId}`)
    }
  }
  const diffed = diffMapKeys(prevValue, nextValue, (tabId) => {
    refs.push(rowShareRef(tabId))
    addPtyRef(prevMap?.[tabId])
    addPtyRef(nextMap?.[tabId])
    return refs.length <= MAX_DIFFED_WORKSPACES * 3
  })
  return diffed ? refs : null
}

/** The worktrees of the closed-tab marks that changed; null when the map cannot be diffed. */
function refsOfChangedClosedTabs(prevValue: unknown, nextValue: unknown): string[] | null {
  const refs: string[] = []
  const prevMap = isPlainRecord(prevValue) ? prevValue : undefined
  const nextMap = isPlainRecord(nextValue) ? nextValue : undefined
  const addWorktreeRef = (mark: unknown): void => {
    if (isPlainRecord(mark) && typeof mark.worktreeId === 'string') {
      refs.push(worktreeShareRef(mark.worktreeId))
    }
  }
  const diffed = diffMapKeys(prevValue, nextValue, (tabId) => {
    addWorktreeRef(prevMap?.[tabId])
    addWorktreeRef(nextMap?.[tabId])
    return refs.length <= MAX_DIFFED_WORKSPACES * 2
  })
  return diffed ? refs : null
}

/** The row and the leaf of a `tab:leaf` pane key; null when it is not one. */
function refsOfPane(paneKey: string): string[] | null {
  const separator = paneKey.lastIndexOf(':')
  return separator <= 0 || separator >= paneKey.length - 1
    ? null
    : [rowShareRef(paneKey.slice(0, separator)), leafShareRef(paneKey.slice(separator + 1))]
}

type PartitionSessionDiff = {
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
  let remoteSessionRefs: readonly string[] | null = []
  let closedTabRefs: readonly string[] | null = []
  const fields = new Set([...Object.keys(prevRecord), ...Object.keys(nextRecord)])

  for (const field of fields) {
    const prevValue = prevRecord[field]
    const nextValue = nextRecord[field]
    if (prevValue === nextValue || PURE_VIEW_FIELDS.has(field) || READ_IGNORED_FIELDS.has(field)) {
      continue
    }
    if (field === 'remoteSessionIdsByTabId') {
      remoteSessionRefs = refsOfChangedRemoteSessions(prevValue, nextValue)
      if (!remoteSessionRefs) {
        return null
      }
      continue
    }
    if (field === 'closedTerminalTabTombstonesByTabId') {
      closedTabRefs = refsOfChangedClosedTabs(prevValue, nextValue)
      if (!closedTabRefs) {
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

  // Rows and panes name no workspace of their own; the previous load knows which ones held them.
  const addHolders = (ref: string): boolean => {
    for (const key of previousRefs.byKey.keysFor(ref)) {
      written.add(key)
      if (written.size > MAX_DIFFED_WORKSPACES) {
        return false
      }
    }
    return true
  }
  if (
    !remoteSessionRefs.every(addHolders) ||
    !closedTabRefs.every(addHolders) ||
    !changedLayoutTabIds.every((tabId) => addHolders(rowShareRef(tabId))) ||
    !changedPaneKeys.every((paneKey) => refsOfPane(paneKey)?.every(addHolders))
  ) {
    return null
  }
  return { written, viewOnlyKeys }
}
