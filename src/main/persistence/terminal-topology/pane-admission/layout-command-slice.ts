// The ids a layout command names, so main loads only the workspaces it can read. Null keeps a whole-partition load:
// a command that reads ids the slice does not tie (browser pages, renamed editor files, live terminals) or several workspaces.

import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { loadWorkspaceLayoutWithoutReport } from '../../../../shared/workspace-layout/persistence/workspace-layout-load'
import type {
  LoadedWorkspaceLayout,
  WorkspaceLayoutLoadContext
} from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import { saveWorkspaceLayout } from '../../../../shared/workspace-layout/persistence/workspace-layout-save'
import type { LayoutCommand } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import type { WorkspaceLayoutModel } from '../../../../shared/workspace-layout/workspace-layout-model'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { PartitionEditorViews } from '../../loading-store/workspace-sessions/layout-editor-views'
import { patchSlicedSession } from './pane-admission-change'
import { loadPaneCommandSlice, type PaneCommandIds } from './pane-admission-slice-load'
import { isReplayingFullSlicedOracle, noteSliceUsedForOracle } from './sliced-command-load-oracle'

function layoutCommandSliceIds(command: LayoutCommand): PaneCommandIds | null {
  const { workspace } = command
  switch (command.type) {
    case 'renameTab':
    case 'setTabProps':
    case 'equalizePanes':
    case 'setPaneRatios':
      return { workspace, tabIds: [command.tabId], leafIds: [] }
    case 'renamePane':
    case 'setPaneGrid':
    case 'closePane':
    case 'setChatPane':
      return { workspace, tabIds: [command.tabId], leafIds: [command.leafId ?? undefined] }
    case 'movePane':
      return { workspace, tabIds: [command.tabId], leafIds: [command.leafId, command.targetLeafId] }
    case 'splitPane':
      return { workspace, tabIds: [command.tabId], leafIds: [command.leafId, command.newLeafId] }
    case 'closeTabs':
      return { workspace, tabIds: command.tabIds, leafIds: [] }
    case 'moveTab':
      return { workspace, tabIds: [command.tabId], leafIds: [], groupIds: [command.toGroupId] }
    case 'splitGroup':
      return { workspace, tabIds: [command.tabId], leafIds: [], groupIds: [command.besideGroupId] }
    case 'setGroupRatios':
      return { workspace, tabIds: [], leafIds: [] }
    case 'createTerminalTab':
      return command.adopt
        ? null
        : {
            workspace,
            tabIds: [command.tabId, command.afterTabId],
            leafIds: [command.leafId],
            groupIds: [command.groupId, command.split?.besideGroupId]
          }
    // An editor open reads its own workspace's files and checks its drawn id against every workspace's tabs.
    case 'openEditorTab':
      return {
        workspace,
        tabIds: [command.tabId],
        leafIds: [],
        groupIds: [command.groupId, command.split?.besideGroupId, command.split?.besideLastGroupId]
      }
    case 'promotePreviewTab':
      return { workspace, tabIds: [command.tabId], leafIds: [] }
    case 'applyDefaultTabs':
    case 'closeBrowserPage':
    case 'movePaneToNewTab':
    case 'moveTabToWorkspace':
    case 'openAgentSessionTab':
    case 'openBrowserPage':
    case 'openBrowserTab':
    case 'openRoomTab':
    case 'openSimulatorTab':
    case 'releasePaneTerminal':
    case 'renameEditorFiles':
    case 'replaceTabContent':
    case 'restartPane':
    case 'setBrowserTabProfile':
    case 'setDefaultTabsApplied':
    case 'sleep':
    case 'startPane':
    case 'wake':
      return null
  }
}

/** Main-owned layouts load only the workspaces the command can read, so its cost does not grow with the partition. */
export function loadLayoutCommand(
  hostId: ExecutionHostId,
  session: WorkspaceSessionState,
  command: LayoutCommand,
  context: WorkspaceLayoutLoadContext
): { loaded: LoadedWorkspaceLayout; sliced: boolean } {
  const forceFull =
    (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
    isReplayingFullSlicedOracle()
  const ids = ORCA_LAYOUT_OWNER_IS_MAIN && !forceFull ? layoutCommandSliceIds(command) : null
  const slice = ids ? loadPaneCommandSlice(hostId, session, ids, context) : null
  if ((import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') && slice) {
    noteSliceUsedForOracle()
  }
  return slice
    ? { loaded: slice.loaded, sliced: true }
    : { loaded: loadWorkspaceLayoutWithoutReport(hostId, session, context), sliced: false }
}

export function slicedRecords(
  session: WorkspaceSessionState,
  loaded: LoadedWorkspaceLayout,
  after: WorkspaceSessionState
): WorkspaceSessionState | null {
  const patched = patchSlicedSession(session, saveWorkspaceLayout(loaded), after)
  return patched === session ? null : patched
}

/** The partition's views with the sliced workspaces' replaced by the command's. */
export function withSliceViews(
  views: PartitionEditorViews,
  slice: WorkspaceLayoutModel,
  changed: PartitionEditorViews
): PartitionEditorViews {
  const next: Record<string, PartitionEditorViews[string]> = { ...views }
  for (const key of Object.keys(slice.workspaces)) {
    delete next[key]
  }
  return Object.assign(next, changed)
}
