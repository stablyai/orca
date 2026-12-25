import { resolveMobileSessionActiveTab } from '../../session-tabs/layout/mobile-session-tab-selection'
import type {
  RuntimeMobileSessionClientTab,
  RuntimeMobileSessionTerminalClientTab,
  RuntimeMobileSessionTerminalTab
} from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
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

function liveBinding(
  host: RuntimeMobileSessionProjectionHost,
  snapshot: RuntimeMobileSessionTabsSnapshot,
  tab: RuntimeMobileSessionTerminalTab
): string | RuntimePtyWorktreeRecord | null {
  const id = host.leaves.get(host.getLeafKey(tab.parentTabId, tab.leafId))?.ptyId
  if (id && isPtyLive(host, id)) {
    return id
  }
  const pty = findSnapshotPty(host, snapshot, tab)
  return pty?.connected && isPtyLive(host, pty.ptyId) ? pty : null
}

export function shownTerminalHandle(
  snapshot: RuntimeMobileSessionTabsSnapshot,
  host: RuntimeMobileSessionProjectionHost
): string | null {
  // As in the client frame, remove duplicate PTYs before choosing a split's active pane.
  const claimed = new Set<string>()
  const rows = snapshot.tabs.filter((tab) => {
    if (tab.type !== 'terminal') {
      return true
    }
    if (!hasValidMobileTerminalTabIdentity(tab)) {
      return false
    }
    const binding = liveBinding(host, snapshot, tab)
    const id = typeof binding === 'string' ? binding : binding?.ptyId
    if (id) {
      if (claimed.has(id)) {
        return false
      }
      claimed.add(id)
    }
    return true
  })
  const tab = resolveMobileSessionActiveTab(snapshot, rows)
  if (tab?.type !== 'terminal') {
    return null
  }
  const binding = liveBinding(host, snapshot, tab)
  const pty =
    typeof binding === 'string'
      ? readyTerminalPty(host, snapshot.worktree, tab, mobileTerminalTabPaneKey(tab), binding, null)
      : binding
  return pty ? host.issuePtyHandle(pty) : null
}

export function isShownReadyTerminalTab(
  tab: RuntimeMobileSessionClientTab
): tab is Extract<RuntimeMobileSessionTerminalClientTab, { status: 'ready' }> {
  return tab.type === 'terminal' && tab.isActive && tab.status === 'ready'
}
