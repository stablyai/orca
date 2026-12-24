// Classifies layout commands eligible for write-behind persistence under main-owned layout.
// Only layout-only edits within one workspace qualify; terminal lifecycle, window ownership,
// tab/entity creation, cross-workspace moves, and metadata writes stay save-first.

import type { LayoutCommand } from '../../../shared/workspace-layout/workspace-layout-command-types'

/** Coalescing debounce for write-behind layout edits (matches legacy renderer save debounce). */
export const LAYOUT_WRITE_BEHIND_DEBOUNCE_MS = 150
/** Upper bound on deferring continuous layout edits (e.g. pane resize drags). */
export const LAYOUT_WRITE_BEHIND_MAX_WAIT_MS = 1_000
/** Initial retry delay after a failed write-behind flush (doubles on consecutive failures up to cap). */
export const LAYOUT_WRITE_BEHIND_RETRY_MS = 1_000
/** Upper bound on retry backoff for consecutive failed persistence flushes. */
export const LAYOUT_WRITE_BEHIND_RETRY_MAX_MS = 30_000

/**
 * Exhaustive classification of LayoutCommand types.
 * True only for in-workspace layout-only geometry/order edits that do not start, restart,
 * close, detach, bind, or sleep terminals, change window ownership, or create/delete workspaces/tabs.
 */
export function isWriteBehindLayoutCommand(command: Pick<LayoutCommand, 'type'>): boolean {
  switch (command.type) {
    // Write-behind: layout-only edits within one workspace.
    case 'splitPane':
    case 'movePane':
    case 'equalizePanes':
    case 'setPaneRatios':
    case 'setGroupRatios':
    case 'setPaneGrid':
    case 'moveTab':
    case 'moveTabs':
    case 'splitGroup':
    case 'createEmptyGroup':
    case 'closeEmptyGroup':
    case 'setTabFolder':
    case 'updateTabFolder':
      return true

    // Save-first: starts, restarts, closes, moves, binds, sleeps, or wakes terminals;
    // creates/closes tabs or entities; moves across workspaces; renames or edits metadata.
    case 'createTerminalTab':
    case 'closePane':
    case 'startPane':
    case 'restartPane':
    case 'sleep':
    case 'wake':
    case 'releasePaneTerminal':
    case 'movePaneToNewTab':
    case 'movePaneToTab':
    case 'closeTabs':
    case 'moveTabToWorkspace':
    case 'openEditorTab':
    case 'openBrowserTab':
    case 'openBrowserPage':
    case 'closeBrowserPage':
    case 'openAgentSessionTab':
    case 'openRoomTab':
    case 'openSimulatorTab':
    case 'replaceTabContent':
    case 'setBrowserTabProfile':
    case 'applyDefaultTabs':
    case 'setDefaultTabsApplied':
    case 'renameTab':
    case 'renamePane':
    case 'setTabProps':
    case 'setChatPane':
    case 'promotePreviewTab':
    case 'clearEditorFileUntitled':
    case 'renameEditorFiles':
      return false
  }
}
