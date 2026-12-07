import { structuralValuesEqual } from '../../../../../shared/collections/structural-value-equality'
import { isLayoutSessionField } from '../../../../../shared/workspace-layout/persistence/workspace-layout-beside'
import type { WindowViewRecord } from '../../../../../shared/workspace-layout/persistence/window-view-record'
import type { WorkspaceSessionEntriesPatch } from '../../../../../shared/workspace-session/workspace-session-entries-patch'
import { isWorkspaceSessionRecord } from '../../../../../shared/workspace-session/workspace-session-host-records'
import type { WorkspaceSessionPatch } from '../../../../../shared/workspace-session/workspace-session-state-types'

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
