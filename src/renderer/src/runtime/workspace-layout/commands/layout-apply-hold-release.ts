// Release one command’s holds together once, on answer or 15s after main replied if its frame never arrives, so holds cannot outlast main’s frames.
// The wait for the reply itself is not timed: main may still be working through earlier commands, and its older frames would drop the drawn change.

import type { DrawnTabHold } from '../intents/layout-owner-drawn-tab-holds'
import type { WindowLayoutCommand } from './layout-apply-send'

const HOLD_TIMEOUT_MS = 15_000

/** Commands that change one tab's panes: frames wait to redraw that tab until the answer is in.
 *  Not closePane, equalizePanes, or movePane: the window draws nothing first, so a hold only kept
 *  main's frame from redrawing the tab until its disk write. */
const PANE_COMMANDS: ReadonlySet<string> = new Set<WindowLayoutCommand['type']>([
  'splitPane',
  'renamePane',
  'setPaneRatios',
  'setChatPane',
  'movePaneToNewTab'
])

export function holdsPaneTree(commandType: string): boolean {
  return PANE_COMMANDS.has(commandType)
}

export type LayoutApplyHoldRelease = {
  /** Main replied: from now on only its frame is awaited, for at most 15s. */
  replied: () => void
  release: () => void
}

/** The tabs, by workspace, that a command the window already drew changes. */
export function drawnTabHolds(worktreeId: string, command: WindowLayoutCommand): DrawnTabHold[] {
  switch (command.type) {
    case 'closeTabs':
      return [{ workspace: worktreeId, ids: command.tabIds }]
    case 'setTabProps':
    case 'createTerminalTab':
      return [{ workspace: worktreeId, ids: [command.tabId] }]
    case 'setGroupRatios':
      return [{ workspace: worktreeId, ids: [], groupLayout: true }]
    // The group itself is held: frames keep it as drawn (there, or closed) until the answer.
    case 'createEmptyGroup':
    case 'closeEmptyGroup':
      return [{ workspace: worktreeId, ids: [command.groupId], groupLayout: true }]
    // Pane commands hold their drawn tree; records are not frame-drawn. Editor/browser/chat/simulator opens and page changes send before drawing.
    // Renames, tab moves, folders and group splits are main-first: the window draws them from main's frame.
    case 'renameTab':
    case 'moveTab':
    case 'moveTabs':
    case 'setTabFolder':
    case 'updateTabFolder':
    case 'splitGroup':
    case 'openBrowserTab':
    case 'openBrowserPage':
    case 'closeBrowserPage':
    case 'replaceTabContent':
    case 'setBrowserTabProfile':
    case 'openAgentSessionTab':
    case 'openSimulatorTab':
    case 'openRoomTab':
    case 'openEditorTab':
    case 'promotePreviewTab':
    case 'clearEditorFileUntitled':
    case 'moveTabToWorkspace':
    case 'renameEditorFiles':
    case 'splitPane':
    case 'closePane':
    case 'renamePane':
    case 'equalizePanes':
    case 'movePane':
    case 'movePaneToTab':
    case 'setPaneRatios':
    case 'setChatPane':
    case 'movePaneToNewTab':
    case 'sleep':
    case 'wake':
    case 'startPane':
    case 'restartPane':
    case 'setDefaultTabsApplied':
      return []
  }
}

export function releaseLayoutApplyHolds(
  commandType: string,
  holds: readonly ((() => void) | null)[]
): LayoutApplyHoldRelease {
  const held = holds.filter((hold) => hold !== null)
  let released = false
  let expiry: ReturnType<typeof setTimeout> | undefined
  // Defer a task: promise-resolving handlers such as drag-out act in awaiting callers’ microtasks.
  const release = (): void => {
    clearTimeout(expiry)
    if (released) {
      return
    }
    released = true
    for (const hold of held) {
      setTimeout(hold, 0)
    }
  }
  const replied = (): void => {
    if (released || held.length === 0 || expiry !== undefined) {
      return
    }
    expiry = setTimeout(() => {
      console.warn(`[layout-owner] ${commandType} hold released: no frame in 15s`)
      release()
    }, HOLD_TIMEOUT_MS)
  }
  return { replied, release }
}
