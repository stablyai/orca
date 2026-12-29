import type { WindowViewRecord } from '../../../../../shared/workspace-layout/persistence/window-view-record'
import type { WorkspaceSessionState } from '../../../../../shared/workspace-session/workspace-session-state-types'

const WORKSPACE_MAPS = [
  'groups',
  'lastFocusedAt',
  'editorDrafts',
  'tabLabels',
  'browserTabs'
] as const satisfies readonly (keyof WindowViewRecord)[]

/** The window lists such a workspace only for unsaved text waiting there; it never drew the tabs. */
function hasOnlyWaitingDrafts(window: WorkspaceSessionState, key: string): boolean {
  return (
    (window.openFilesByWorktree?.[key]?.length ?? 0) > 0 &&
    !window.unifiedTabs?.[key]?.length &&
    !window.tabsByWorktree[key]?.length
  )
}

/** Reporting tabs the window never drew would blank the names main keeps for them. */
export function withoutWaitingDraftWorkspaces(
  view: WindowViewRecord,
  window: WorkspaceSessionState
): WindowViewRecord {
  if (!view.tabLabels) {
    return view
  }
  const waiting = new Set(view.workspaces.filter((key) => hasOnlyWaitingDrafts(window, key)))
  if (waiting.size === 0) {
    return view
  }
  const workspaces = view.workspaces.filter((key) => !waiting.has(key))
  if (workspaces.length === 0) {
    // Without maps a record only keeps visited workspaces' owner rows.
    return { workspaces: view.workspaces }
  }
  const kept: WindowViewRecord = { ...view, workspaces }
  for (const map of WORKSPACE_MAPS) {
    const entries = view[map]
    if (entries) {
      const shown = Object.entries(entries).filter(([key]) => !waiting.has(key))
      Reflect.set(kept, map, Object.fromEntries(shown))
    }
  }
  return kept
}
