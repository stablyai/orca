// Main drops panes before terminal exit: release terminals still in the closed tab or now unbound, but retain those moved to another tab.
import type { RuntimeMobileSessionTabsSnapshot } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeMobileSessionTerminalTab } from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { ConfirmedTerminal } from '#shared/workspace-layout/terminal-surfaces/terminal-surface-close-target'
import type { SessionTabClosingDeps } from './session-tab-closing-contract'
import type { TerminalAsk } from './tab-close-refusals'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'

export type ConfirmedStop = {
  terminal: ConfirmedTerminal
  canClose: () => boolean
  canStop: () => boolean
  canRetire: () => boolean
}

/** A delayed confirmation names one process in one pane, even when the pane or PTY id is reused. */
export function captureConfirmedStop(
  { worktreeId, tabId, tab, options }: TerminalAsk,
  { records, tabs }: Pick<SessionTabClosingDeps, 'records' | 'tabs'>,
  samePane: (committed?: boolean) => boolean
): ConfirmedStop | null {
  const { parentTabId, leafId } = tab
  const handle = options.expectedTerminalHandle
  const original = tabs.findPtyForMobileTerminalTab(worktreeId, tab)
  const sameTarget = () => {
    const live = tabs.mobileSessionTabsByWorktree
      .get(worktreeId)
      ?.tabs.find((row) => row.id === tabId)
    return (
      live?.type === 'terminal' &&
      live.parentTabId === parentTabId &&
      live.leafId === leafId &&
      tabs.findPtyForMobileTerminalTab(worktreeId, live) === original &&
      samePane()
    )
  }
  if (handle === null) {
    return !original && sameTarget()
      ? {
          terminal: { worktreeId, leafId, ptyId: null },
          canClose: sameTarget,
          canStop: () => false,
          canRetire: () => samePane(true)
        }
      : null
  }
  if (
    !handle ||
    !original ||
    (tab.ptyId && tab.ptyId !== original.ptyId) ||
    (tab.incarnationId && tab.incarnationId !== original.incarnationId)
  ) {
    return null
  }
  const { ptyId, incarnationId } = original
  const currentHandle = () =>
    records.handleByPtyId.get(ptyId) ?? records.terminalHandles.findForPty(ptyId)
  const unchanged = (pty: RuntimePtyWorktreeRecord) =>
    pty.incarnationId === incarnationId && (incarnationId != null || pty === original)
  // After the commit a move or exit releases the old row. A replacement still needs it.
  const canRetire = () => {
    const current = records.ptysById.get(ptyId)
    return samePane(true) && (!current || unchanged(current))
  }
  const canStop = () => {
    const current = records.ptysById.get(ptyId)
    if (!current || !unchanged(current)) {
      return false
    }
    const { tabId: owner, paneKey } = records.paneOfPty(current)
    return (!owner || owner === parentTabId) && (!paneKey || paneKey === `${parentTabId}:${leafId}`)
  }
  const canClose = () => sameTarget() && currentHandle() === handle && canStop()
  return canClose()
    ? { terminal: { worktreeId, leafId, ptyId }, canClose, canStop, canRetire }
    : null
}

/** Whether the terminal belongs to the tab: main holds it there, or in no pane. */
export function terminalIsOfTab(heldTabId: string | null, parentTabId: string): boolean {
  return heldTabId === parentTabId || heldTabId === null
}

/** Capture the tab's terminals before close drops their panes; a row with none captured is looked up when asked. */
export function liveTerminalsOfTab(
  snapshot: RuntimeMobileSessionTabsSnapshot,
  parentTabId: string,
  find: (row: RuntimeMobileSessionTerminalTab) => RuntimePtyWorktreeRecord | null
): (row: RuntimeMobileSessionTerminalTab) => RuntimePtyWorktreeRecord | null {
  const live = new Map<string, RuntimePtyWorktreeRecord | null>()
  for (const row of snapshot.tabs) {
    if (row.type === 'terminal' && row.parentTabId === parentTabId) {
      live.set(row.id, find(row))
    }
  }
  return (row) => live.get(row.id) ?? find(row)
}
