// O(changed keys) view builder for keyed entries writes on main-owned layout partitions.

import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../../../../shared/orca-profiles/constants'
import { isLayoutSessionField } from '../../../../../shared/workspace-layout/persistence/workspace-layout-beside'
import {
  viewRecordWorkspacesOf,
  windowViewRecordOf,
  type WindowViewRecord
} from '../../../../../shared/workspace-layout/persistence/window-view-record'
import {
  diffJsonValues,
  MAX_LAYOUT_CACHE_ORACLE_WORKSPACES
} from '../../../../../shared/workspace-layout/layout-cache-oracle-diff'
import type { WorkspaceSessionEntriesPatch } from '../../../../../shared/workspace-session/workspace-session-entries-patch'
import { isWorkspaceSessionRecord } from '../../../../../shared/workspace-session/workspace-session-host-records'
import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '../../../../../shared/workspace-session/workspace-session-state-types'
import {
  failRendererLayoutCacheOracle,
  isRendererLayoutCacheOracleEnabled
} from '../../../runtime/workspace-layout/testing/renderer-open-files-oracle-harness'
import { ownWorkspaceKeys } from '../ownership/own-workspace-entries'
import type { PartitionSaveIndex } from './partition-save-index'
import { buildWindowViewRecordFromCopy } from './window-view-record-from-copy'

// Mutable layout maps owned by this module so consecutive keyed writes update changed keys in O(1).
const ownedLayoutRecords = new WeakSet<Record<string, unknown>>()

export const KEYED_WORKSPACE_LAYOUT_FIELDS = new Set<string>([
  'tabsByWorktree',
  'unifiedTabs',
  'tabGroups',
  'tabGroupLayouts',
  'openFilesByWorktree',
  'browserTabsByWorktree'
])

function setOwnEntry(record: Record<string, unknown>, key: string, value: unknown): void {
  if (key === '__proto__') {
    Object.defineProperty(record, key, {
      value,
      enumerable: true,
      configurable: true,
      writable: true
    })
  } else {
    record[key] = value
  }
}

function ensureOwnedRecord(current: unknown): Record<string, unknown> {
  if (isWorkspaceSessionRecord(current)) {
    if (ownedLayoutRecords.has(current)) {
      return current
    }
    const cloned = { ...current }
    ownedLayoutRecords.add(cloned)
    return cloned
  }
  const fresh: Record<string, unknown> = {}
  ownedLayoutRecords.add(fresh)
  return fresh
}

/** Main treats `workspaces` as a key set, so the oracle compares it order-insensitively. */
function withSortedWorkspaces(record: WindowViewRecord | undefined): WindowViewRecord | undefined {
  return record ? { ...record, workspaces: [...record.workspaces].sort() } : undefined
}

export function verifyWindowViewRecordOracle(
  hostId: ExecutionHostId,
  sources: readonly WorkspaceSessionPatch[],
  windowState: WorkspaceSessionState,
  patch: WorkspaceSessionEntriesPatch,
  changed: ReadonlySet<string>,
  view: WindowViewRecord | undefined
): void {
  if (
    !(import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') ||
    !isRendererLayoutCacheOracleEnabled() ||
    ownWorkspaceKeys(windowState.tabsByWorktree ?? {}).length > MAX_LAYOUT_CACHE_ORACLE_WORKSPACES
  ) {
    return
  }
  const expectedWorkspaces = viewRecordWorkspacesOf(sources, patch)
  const expectedView =
    expectedWorkspaces?.size === 0
      ? undefined
      : windowViewRecordOf(
          hostId,
          windowState,
          expectedWorkspaces && [...expectedWorkspaces],
          changed
        )
  const diffs = diffJsonValues(
    'windowViewRecord',
    withSortedWorkspaces(view),
    withSortedWorkspaces(expectedView)
  )
  if (diffs.length > 0) {
    failRendererLayoutCacheOracle('renderer-window-view-record-parity', `host=${hostId}`, diffs)
  }
}

export function applyKeyedEntriesToLayoutCopy(
  hostId: ExecutionHostId,
  copy: WorkspaceSessionPatch,
  index: PartitionSaveIndex,
  patch: WorkspaceSessionEntriesPatch
): WindowViewRecord | undefined {
  const copyFields: Record<string, unknown> = copy
  const workspaces = new Set<string>()
  for (const [field, diff] of Object.entries(patch.entries)) {
    if (!diff) {
      continue
    }
    if (field === 'lastVisitedAtByWorktreeId') {
      for (const key of Object.keys(diff.set)) {
        workspaces.add(key)
      }
      for (const key of diff.remove) {
        workspaces.add(key)
      }
      continue
    }
    if (!isLayoutSessionField(field)) {
      continue
    }
    const record = ensureOwnedRecord(copyFields[field])
    if (copyFields[field] !== record) {
      Reflect.set(copy, field, record)
    }
    for (const [key, value] of Object.entries(diff.set)) {
      workspaces.add(key)
      const prevRows =
        field === 'tabsByWorktree' && copy.tabsByWorktree && Object.hasOwn(copy.tabsByWorktree, key)
          ? copy.tabsByWorktree[key]
          : undefined
      setOwnEntry(record, key, value)
      if (field === 'tabsByWorktree') {
        const nextRows =
          copy.tabsByWorktree && Object.hasOwn(copy.tabsByWorktree, key)
            ? copy.tabsByWorktree[key]
            : undefined
        index.replaceWorkspaceRows(key, prevRows, nextRows, copy.terminalLayoutsByTabId)
      }
    }
    for (const key of diff.remove) {
      workspaces.add(key)
      const prevRows =
        field === 'tabsByWorktree' && copy.tabsByWorktree && Object.hasOwn(copy.tabsByWorktree, key)
          ? copy.tabsByWorktree[key]
          : undefined
      delete record[key]
      if (field === 'tabsByWorktree') {
        index.replaceWorkspaceRows(key, prevRows, undefined, copy.terminalLayoutsByTabId)
      }
    }
  }
  const changed = new Set(Object.keys(patch.entries))
  const windowState: WorkspaceSessionState = { ...getDefaultWorkspaceSession(), ...copy }
  const view =
    workspaces.size === 0
      ? undefined
      : (buildWindowViewRecordFromCopy(windowState, workspaces, changed, index) ??
        windowViewRecordOf(hostId, windowState, [...workspaces], changed))
  verifyWindowViewRecordOracle(hostId, [windowState], windowState, patch, changed, view)
  return view
}
