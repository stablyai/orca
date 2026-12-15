import { resolveMobileSessionActiveTab } from '../../session-tabs/layout/mobile-session-tab-selection'
import type { RuntimeMobileSessionTerminalTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { RuntimeMobileSessionProjectionHost } from './runtime-mobile-session-projection-contract'
import {
  hasValidMobileTerminalTabIdentity,
  mobileTerminalTabPaneKey
} from './mobile-terminal-tab-pane-key'

export function isPtyLive(host: RuntimeMobileSessionProjectionHost, ptyId: string): boolean {
  return host.getPtyAvailability(ptyId) ?? host.ptysById.get(ptyId)?.connected ?? false
}

export function findSnapshotPty(
  host: RuntimeMobileSessionProjectionHost,
  snapshot: RuntimeMobileSessionTabsSnapshot,
  tab: RuntimeMobileSessionTerminalTab
) {
  return host.findPty(snapshot.worktree, tab, {
    allowWorktreeOnlyMatch: !snapshot.publicationEpoch.startsWith('headless')
  })
}

export function readyTerminalPty(
  host: RuntimeMobileSessionProjectionHost,
  worktree: string,
  tab: RuntimeMobileSessionTerminalTab,
  paneKey: string,
  liveLeafPtyId: string | null,
  livePty: RuntimePtyWorktreeRecord | null
) {
  // PTY handles survive renderer graph syncs; epoch-bound leaf handles do not.
  return liveLeafPtyId
    ? host.recordPty(liveLeafPtyId, worktree, {
        tabId: tab.parentTabId,
        paneKey,
        connected: true
      })
    : livePty
}

export function shownTerminalHandle(
  snapshot: RuntimeMobileSessionTabsSnapshot,
  host: RuntimeMobileSessionProjectionHost
): string | null {
  const tab = resolveMobileSessionActiveTab(snapshot, snapshot.tabs)
  if (tab?.type !== 'terminal' || !hasValidMobileTerminalTabIdentity(tab)) {
    return null
  }
  const leafPtyId = host.leaves.get(host.getLeafKey(tab.parentTabId, tab.leafId))?.ptyId
  const liveLeafPtyId = leafPtyId && isPtyLive(host, leafPtyId) ? leafPtyId : null
  const livePty = liveLeafPtyId ? null : findSnapshotPty(host, snapshot, tab)
  const id =
    liveLeafPtyId ?? (livePty?.connected && isPtyLive(host, livePty.ptyId) ? livePty.ptyId : null)
  if (!id) {
    return null
  }

  // The frame gives a shared PTY to its first pane. Keep one lookup index until ownership is settled.
  for (const earlier of snapshot.tabs) {
    if (earlier === tab) {
      break
    }
    if (earlier.type !== 'terminal' || !hasValidMobileTerminalTabIdentity(earlier)) {
      continue
    }
    const bound = host.leaves.get(host.getLeafKey(earlier.parentTabId, earlier.leafId))?.ptyId
    if (bound === id) {
      return null
    }
    const saved = earlier.ptyId ?? earlier.parentLayout?.ptyIdsByLeafId?.[earlier.leafId]
    if ((saved && saved !== id) || (bound && isPtyLive(host, bound))) {
      continue
    }
    const candidate = findSnapshotPty(host, snapshot, earlier)
    if (candidate?.connected && candidate.ptyId === id) {
      return null
    }
  }
  const pty = readyTerminalPty(
    host,
    snapshot.worktree,
    tab,
    mobileTerminalTabPaneKey(tab),
    liveLeafPtyId,
    livePty
  )
  return pty ? host.issuePtyHandle(pty) : null
}
