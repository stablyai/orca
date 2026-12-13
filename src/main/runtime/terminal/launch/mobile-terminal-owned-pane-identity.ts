import { randomUUID } from 'node:crypto'
import type { RuntimeMobileSessionSnapshotTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { RuntimeMobileSessionTabGroup } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { insertTabIdIntoOrder } from '../../../../shared/workspace-layout/tab-groups/tab-order'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { isValidTerminalTabId } from '../../../../shared/workspace-layout/terminal-surfaces/terminal-tab-id'
import type { PtyPane } from '../surface/pty-pane-query'

export type OwnedMobileTerminalPaneIdentity = {
  parentTabId: string
  leafId: string
}

/** Resolve the pane identity for a newly started runtime-owned terminal, refusing closed or unmapped panes under main-owned layout. */
export function resolveOwnedMobileTerminalPaneIdentity(input: {
  recorded: PtyPane
  terminal: { tabId?: string | null; paneKey?: string | null }
  hasMainLayoutStore: boolean
  livePty: { ptyId: string; connected: boolean }
  killOrphanPty: (ptyId: string) => void
}): OwnedMobileTerminalPaneIdentity {
  const { recorded, terminal, hasMainLayoutStore, livePty, killOrphanPty } = input
  const recordedTabId =
    recorded.tabId && isValidTerminalTabId(recorded.tabId) ? recorded.tabId : null
  if (!recordedTabId && hasMainLayoutStore) {
    // Main no longer holds the pane this terminal started for (closed or replaced while spawning).
    if (livePty.connected) {
      killOrphanPty(livePty.ptyId)
    }
    throw new Error('terminal_handle_stale')
  }
  const parentTabId =
    recordedTabId ??
    (terminal.tabId && isValidTerminalTabId(terminal.tabId) ? terminal.tabId : null)
  if (!parentTabId) {
    throw new Error('terminal_handle_stale')
  }
  const leafId =
    parsePaneKey(recorded.paneKey ?? '')?.leafId ??
    parsePaneKey(terminal.paneKey ?? '')?.leafId ??
    randomUUID()
  return { parentTabId, leafId }
}

/** Re-anchor a newly placed terminal tab right after `afterDesktopTabId` within its tab group. */
export function insertOwnedTabAfterDesktopAnchor(
  tabGroups: RuntimeMobileSessionTabGroup[],
  tabs: readonly RuntimeMobileSessionSnapshotTab[],
  parentTabId: string,
  isPinned: boolean,
  afterDesktopTabId: string | undefined
): void {
  if (!afterDesktopTabId) {
    return
  }
  const group = tabGroups.find((candidate) => candidate.tabOrder.includes(parentTabId))
  if (!group?.tabOrder.includes(afterDesktopTabId)) {
    return
  }
  const topLevelTabs = tabs.map((candidate) => ({
    id: candidate.type === 'terminal' ? candidate.parentTabId : candidate.id,
    isPinned: candidate.isPinned === true
  }))
  group.tabOrder = insertTabIdIntoOrder(
    group.tabOrder,
    topLevelTabs,
    parentTabId,
    isPinned,
    afterDesktopTabId
  )
}
