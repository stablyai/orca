import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { structuralValuesEqual } from '../../../../../shared/collections/structural-value-equality'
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

/** Main treats `workspaces` as a key set, so equality and oracle checks compare it order-insensitively. */
export function withSortedViewWorkspaces(
  record: WindowViewRecord | undefined
): WindowViewRecord | undefined {
  return record ? { ...record, workspaces: [...record.workspaces].sort() } : undefined
}

export function hasWindowViewRecordMaps(view: WindowViewRecord): boolean {
  return (
    view.groups !== undefined ||
    view.lastFocusedAt !== undefined ||
    view.editorDrafts !== undefined ||
    view.panes !== undefined ||
    view.scrollback !== undefined ||
    view.terminalRows !== undefined ||
    view.tabLabels !== undefined ||
    view.browserTabs !== undefined
  )
}

export function isUnchangedWindowView(
  previousView: WindowViewRecord | null,
  rawView: WindowViewRecord,
  workspaces: ReadonlySet<string> | null
): boolean {
  return (
    previousView !== null &&
    workspaces !== null &&
    previousView.workspaces.length === workspaces.size &&
    previousView.workspaces.every((key) => workspaces.has(key)) &&
    structuralValuesEqual(withSortedViewWorkspaces(previousView), withSortedViewWorkspaces(rawView))
  )
}

/** Merge only the changed layout entries of a keyed diff onto the partition's window copy. */
export function buildKeyedLayoutSlice(
  previous: WorkspaceSessionPatch,
  patch: WorkspaceSessionEntriesPatch
): WorkspaceSessionPatch | null {
  const previousFields: Readonly<Record<string, unknown>> = previous
  const layoutSlice: WorkspaceSessionPatch = {}
  let hasLayoutChange = false
  for (const [field, changes] of Object.entries(patch.entries)) {
    if (!changes || !isLayoutSessionField(field)) {
      continue
    }
    if (Object.keys(changes.set).length === 0 && changes.remove.length === 0) {
      continue
    }
    hasLayoutChange = true
    const prevField = previousFields[field]
    const nextField: Record<string, unknown> = isWorkspaceSessionRecord(prevField)
      ? { ...prevField }
      : {}
    for (const key of changes.remove) {
      delete nextField[key]
    }
    Object.assign(nextField, changes.set)
    Reflect.set(layoutSlice, field, nextField)
  }
  return hasLayoutChange ? layoutSlice : null
}

/** In test/e2e with the layout-cache oracle enabled, check the indexed view matches full `windowViewRecordOf`. */
export function verifyWindowViewRecordOracle(
  hostId: ExecutionHostId,
  previous: WorkspaceSessionPatch | undefined,
  windowState: WorkspaceSessionState,
  patch: WorkspaceSessionEntriesPatch,
  changed: ReadonlySet<string>,
  rawView: WindowViewRecord | undefined
): void {
  if (
    (import.meta.env.MODE !== 'e2e' && import.meta.env.MODE !== 'test') ||
    !isRendererLayoutCacheOracleEnabled() ||
    ownWorkspaceKeys(windowState.tabsByWorktree ?? {}).length > MAX_LAYOUT_CACHE_ORACLE_WORKSPACES
  ) {
    return
  }
  const expectedWorkspaces = viewRecordWorkspacesOf([previous ?? {}, windowState], patch)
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
    withSortedViewWorkspaces(rawView),
    withSortedViewWorkspaces(expectedView)
  )
  if (diffs.length > 0) {
    failRendererLayoutCacheOracle('renderer-window-view-record-parity', `host=${hostId}`, diffs)
  }
}
