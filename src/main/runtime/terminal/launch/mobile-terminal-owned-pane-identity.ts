import { randomUUID } from 'node:crypto'
import type { RuntimeMobileSessionSnapshotTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { RuntimeMobileSessionTabGroup } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { insertTabIdIntoOrder } from '../../../../shared/workspace-layout/tab-groups/tab-order'
import { placeTabBeforeSavedSibling } from './awaited-agent-tab-placement'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { isValidTerminalTabId } from '../../../../shared/workspace-layout/terminal-surfaces/terminal-tab-id'
import type { PtyPane } from '../surface/pty-pane-query'
import { stopUnownedPtyOnce, type OrphanPtyStopHost } from '../recovery/layout-command-pane-starts'

export type OwnedMobileTerminalPaneIdentity = {
  parentTabId: string
  leafId: string
}

/** Resolve the pane identity for a newly started runtime-owned terminal, refusing closed or unmapped panes under main-owned layout. */
export function resolveOwnedMobileTerminalPaneIdentity(input: {
  recorded: PtyPane
  terminal: {
    tabId?: string | null
    paneKey?: string | null
    ptyId?: string | null
    incarnationId?: string | null
    isReattach?: true
    agentSessionDisposition?: 'created' | 'adopted'
  }
  worktreeId: string
  hasMainLayoutStore: boolean
  livePty: { ptyId: string; connected: boolean }
  stopHost: OrphanPtyStopHost
}): OwnedMobileTerminalPaneIdentity {
  const { recorded, terminal, worktreeId, hasMainLayoutStore, livePty, stopHost } = input
  const recordedTabId =
    recorded.tabId && isValidTerminalTabId(recorded.tabId) ? recorded.tabId : null
  if (!recordedTabId && hasMainLayoutStore) {
    // Only stop the PTY when this fresh start owns the live incarnation (never an adopted or replaced process).
    if (
      livePty.connected &&
      terminal.isReattach !== true &&
      terminal.agentSessionDisposition !== 'adopted' &&
      typeof terminal.ptyId === 'string' &&
      terminal.ptyId === livePty.ptyId
    ) {
      stopUnownedPtyOnce(stopHost, {
        ptyId: livePty.ptyId,
        worktreeId,
        incarnationId: terminal.incarnationId ?? null,
        requireExactIncarnation: true
      })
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

/** Evict expired dispatch recipes so retry maps stay bounded. */
export function pruneExpiredEntries(
  entries: Map<string, { recordedAt: number }>,
  ttlMs: number
): void {
  const now = Date.now()
  for (const [key, entry] of entries) {
    if (now - entry.recordedAt >= ttlMs) {
      entries.delete(key)
    }
  }
}

/** Re-anchor a newly placed terminal tab right after `afterDesktopTabId` within its tab group. */
export function insertOwnedTabAfterDesktopAnchor(
  tabGroups: RuntimeMobileSessionTabGroup[],
  tabs: readonly RuntimeMobileSessionSnapshotTab[],
  parentTabId: string,
  isPinned: boolean,
  afterDesktopTabId: string | undefined,
  savedGroups?: readonly { tabOrder: readonly string[] }[]
): void {
  if (!afterDesktopTabId) {
    placeTabBeforeSavedSibling(tabGroups, savedGroups, parentTabId)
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
