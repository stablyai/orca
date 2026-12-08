// The ids a layout command names, so main loads only the workspaces it can read. Null keeps a whole-partition load:
// a command that reads ids the slice does not tie (browser pages, renamed editor files, live terminals) or several workspaces.

import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import {
  recordLayoutFallback,
  type LayoutFallbackCounterName
} from '../../../../shared/workspace-layout/layout-fallback-counters'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { loadWorkspaceLayoutWithoutReport } from '../../../../shared/workspace-layout/persistence/workspace-layout-load'
import type {
  LoadedWorkspaceLayout,
  WorkspaceLayoutLoadContext
} from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import type { LayoutCommand } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import type { WorkspaceLayoutModel } from '../../../../shared/workspace-layout/workspace-layout-model'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { saveWorkspaceLayout } from '../../../../shared/workspace-layout/persistence/workspace-layout-save'
import { pruneClosedTerminalTabTombstones } from '../../../../shared/workspace-layout/terminal-surfaces/closed-terminal-tab-tombstones'
import type { PartitionHeldLayout } from '../../loading-store/workspace-sessions/held-layouts'
import { patchSlicedSession } from './pane-admission-change'
import {
  loadBatchCommandSlice,
  loadPaneCommandSlice,
  type PaneCommandIds
} from './pane-admission-slice-load'
import {
  isReplayingFullSlicedOracle,
  noteSliceUsedForOracle,
  oracleNow
} from './sliced-command-load-oracle'

export function layoutCommandSliceIds(command: LayoutCommand): PaneCommandIds | null {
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
    case 'releasePaneTerminal':
      return { workspace, tabIds: [command.tabId], leafIds: [command.leafId] }
    case 'startPane':
    case 'restartPane': {
      const parsed = parsePaneKey(command.paneKey)
      return {
        workspace,
        tabIds: [parsed?.tabId],
        leafIds: [parsed?.leafId]
      }
    }
    case 'sleep':
    case 'wake': {
      const parsed = (command.paneKeys ?? []).map((paneKey) => parsePaneKey(paneKey))
      return {
        workspace,
        tabIds: parsed.map((entry) => entry?.tabId),
        leafIds: parsed.map((entry) => entry?.leafId)
      }
    }
    case 'movePane':
      return { workspace, tabIds: [command.tabId], leafIds: [command.leafId, command.targetLeafId] }
    case 'splitPane':
      return { workspace, tabIds: [command.tabId], leafIds: [command.leafId, command.newLeafId] }
    case 'closeTabs':
      return { workspace, tabIds: command.tabIds, leafIds: [] }
    case 'moveTab':
      return { workspace, tabIds: [command.tabId], leafIds: [], groupIds: [command.toGroupId] }
    case 'moveTabs':
      return {
        workspace,
        tabIds: command.moves.map((move) => move.tabId),
        leafIds: [],
        groupIds: [command.toGroupId]
      }
    case 'splitGroup':
      return { workspace, tabIds: [command.tabId], leafIds: [], groupIds: [command.besideGroupId] }
    case 'setGroupRatios':
    case 'closeEmptyGroup':
      return { workspace, tabIds: [], leafIds: [] }
    case 'createEmptyGroup':
      return {
        workspace,
        tabIds: [],
        leafIds: [],
        groupIds: [command.groupId, command.split.besideGroupId, command.split.besideLastGroupId]
      }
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
    // A chat open reads its own workspace and checks its drawn id against every workspace's tabs.
    case 'openAgentSessionTab':
      return {
        workspace,
        tabIds: [command.tabId, command.afterTabId],
        leafIds: [],
        groupIds: [command.groupId, command.split?.besideGroupId, command.split?.besideLastGroupId]
      }
    case 'promotePreviewTab':
      return { workspace, tabIds: [command.tabId], leafIds: [] }
    case 'clearEditorFileUntitled':
      return { workspace, tabIds: [], leafIds: [] }
    case 'setDefaultTabsApplied':
      return { workspace, tabIds: [], leafIds: [] }
    case 'applyDefaultTabs':
      return {
        workspace,
        tabIds: command.tabs.map((tab) => tab.tabId),
        leafIds: command.tabs.map((tab) => tab.leafId)
      }
    case 'closeBrowserPage':
    case 'setBrowserTabProfile':
      return { workspace, tabIds: [command.browserTabId], leafIds: [] }
    case 'openBrowserPage':
      return {
        workspace,
        tabIds: [command.browserTabId],
        leafIds: [],
        pageIds: [command.pageId]
      }
    case 'replaceTabContent':
      return {
        workspace,
        tabIds: [command.replacement.browserTabId],
        leafIds: [],
        pageIds: [command.replacement.pageId, command.replacement.newPageId]
      }
    case 'openBrowserTab':
      return {
        workspace,
        tabIds: [command.tabId, command.browserTabId],
        leafIds: [],
        groupIds: [command.groupId, command.split?.besideGroupId, command.split?.besideLastGroupId],
        pageIds: [command.pageId]
      }
    case 'openRoomTab':
    case 'openSimulatorTab':
      return {
        workspace,
        tabIds: [command.tabId],
        leafIds: [],
        groupIds: [command.groupId, command.split?.besideGroupId, command.split?.besideLastGroupId]
      }
    case 'movePaneToNewTab':
      return {
        workspace,
        tabIds: [command.tabId, command.windowDetach?.tabId],
        leafIds: [command.leafId],
        groupIds: [command.groupId]
      }
    case 'moveTabToWorkspace':
      return {
        workspace,
        extraWorkspaces: [command.toWorkspace],
        tabIds: command.tabs.flatMap((move) => [move.tabId, move.newTabId]),
        leafIds: [],
        groupIds: [command.groupId]
      }
    case 'renameEditorFiles':
      return {
        workspace,
        extraWorkspaces: (command.alsoIn ?? []).map((part) => part.workspace),
        tabIds: [command, ...(command.alsoIn ?? [])].flatMap((part) =>
          part.renames.flatMap((rename) => [rename.fileId, rename.newFileId])
        ),
        leafIds: []
      }
  }
}

type SlicedLoadFallback =
  | LayoutFallbackCounterName
  | { unsliced: LayoutFallbackCounterName; sliceFallback: LayoutFallbackCounterName }

const isOracleFullReplay = (): boolean =>
  (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
  isReplayingFullSlicedOracle()

/** Load only the workspaces named by items when main owns layout; fall back to the whole partition. */
export function loadSlicedLayout(
  hostId: WorkspaceSessionPartitionId,
  session: WorkspaceSessionState,
  items: readonly PaneCommandIds[] | null,
  context: WorkspaceLayoutLoadContext,
  fallback?: SlicedLoadFallback
): { loaded: LoadedWorkspaceLayout; sliced: boolean } {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return { loaded: loadWorkspaceLayoutWithoutReport(hostId, session, context), sliced: false }
  }
  const forceFull = isOracleFullReplay()
  // A lone chooser's workspace has no saved record for a slice to name; others' slices never load one.
  const emptyKeys = context.emptyGroupKeys?.() ?? []
  const targetsEmpty =
    emptyKeys.length > 0 &&
    items !== null &&
    items.some((item) =>
      [item.workspace, ...(item.extraWorkspaces ?? [])].some((key) => emptyKeys.includes(key))
    )
  const sliceItems =
    !forceFull && items !== null && items.length > 0 && !targetsEmpty ? items : null
  const sliceContext = { ...context, emptyGroupKeys: () => [] }
  const slice = sliceItems
    ? sliceItems.length === 1
      ? loadPaneCommandSlice(hostId, session, sliceItems[0]!, sliceContext)
      : loadBatchCommandSlice(hostId, session, sliceItems, sliceContext)
    : null
  if ((import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') && slice) {
    noteSliceUsedForOracle()
  }
  if (slice) {
    return { loaded: slice.loaded, sliced: true }
  }
  if (!forceFull && fallback) {
    recordLayoutFallback(
      typeof fallback === 'string'
        ? fallback
        : sliceItems
          ? fallback.sliceFallback
          : fallback.unsliced
    )
  }
  return { loaded: loadWorkspaceLayoutWithoutReport(hostId, session, context), sliced: false }
}

/** Main-owned layouts load only the workspaces the command can read, so its cost does not grow with the partition. */
export function loadLayoutCommand(
  hostId: WorkspaceSessionPartitionId,
  session: WorkspaceSessionState,
  command: LayoutCommand,
  context: WorkspaceLayoutLoadContext
): { loaded: LoadedWorkspaceLayout; sliced: boolean } {
  const ids = ORCA_LAYOUT_OWNER_IS_MAIN ? layoutCommandSliceIds(command) : null
  return loadSlicedLayout(hostId, session, ids ? [ids] : null, context, {
    unsliced: 'command_load.unsliced_command',
    sliceFallback: 'command_load.slice_fallback'
  })
}

export function slicedRecords(
  session: WorkspaceSessionState,
  loaded: LoadedWorkspaceLayout,
  after: WorkspaceSessionState
): WorkspaceSessionState | null {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return null
  }
  const patched = patchSlicedSession(session, saveWorkspaceLayout(loaded), after)
  return patched === session ? null : patched
}

/** The partition's views with the sliced workspaces' replaced by the command's. */
export function withSliceViews(
  views: PartitionHeldLayout,
  slice: WorkspaceLayoutModel,
  changed: PartitionHeldLayout
): PartitionHeldLayout {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return views
  }
  const next: Record<string, PartitionHeldLayout[string]> = { ...views }
  for (const key of Object.keys(slice.workspaces)) {
    delete next[key]
  }
  return Object.assign(next, changed)
}

export function pruneClosedTabTombstonesForCommand(
  command: LayoutCommand,
  session: WorkspaceSessionState
): { session: WorkspaceSessionState; pruned: boolean } {
  if (command.type !== 'closeTabs' || !command.recordClose) {
    return { session, pruned: false }
  }
  const records = session.closedTerminalTabTombstonesByTabId
  const now =
    import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test' ? oracleNow() : Date.now()
  const kept = pruneClosedTerminalTabTombstones(records, now)
  return {
    session: { ...session, closedTerminalTabTombstonesByTabId: kept },
    pruned: Object.keys(kept).length !== Object.keys(records ?? {}).length
  }
}
