import type { RuntimeMobileSessionTabsResult } from '../../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { parseRemoteRuntimePtyId } from '../../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { collectTerminalLayoutPaneLeafIds } from '../../../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import { useAppStore } from '../../../../store/index'
import { classifyMirrorRestoredTerminal } from './mirror-restored-terminal-verdict'

export type MirrorRestoredTerminalAttach = 'proceed' | 'tab-gone' | 'leaf-gone'

const rendererBootAt = Date.now()
const confirmedTabs = new Set<string>()
const settledPanes = new Map<string, MirrorRestoredTerminalAttach>()
const restoredLeavesByTab = new Map<string, ReadonlySet<string>>()

function tabKey(environmentId: string, worktreeId: string, tabId: string): string {
  return `${environmentId}\0${worktreeId}\0${tabId}`
}

function isMirrorRestoredTerminalTab(
  environmentId: string,
  worktreeId: string,
  tabId: string
): boolean {
  const tab = (useAppStore.getState()?.tabsByWorktree?.[worktreeId] ?? []).find(
    (candidate) => candidate.id === tabId
  )
  if (!tab || typeof tab.createdAt !== 'number' || tab.createdAt >= rendererBootAt) {
    return false
  }
  const owner = tab.ptyId ? parseRemoteRuntimePtyId(tab.ptyId)?.environmentId : null
  return !owner || owner === environmentId
}

// Leaves split off in this window never came from the mirror, so only the layout seen at first attach is gated.
function restoredLeaves(key: string, tabId: string): ReadonlySet<string> {
  let leaves = restoredLeavesByTab.get(key)
  if (!leaves) {
    leaves = new Set(
      collectTerminalLayoutPaneLeafIds(useAppStore.getState()?.terminalLayoutsByTabId?.[tabId])
    )
    restoredLeavesByTab.set(key, leaves)
  }
  return leaves
}

export function mirrorRestoredTerminalAwaitsConfirmation(
  environmentId: string,
  worktreeId: string,
  tabId: string
): boolean {
  return (
    isMirrorRestoredTerminalTab(environmentId, worktreeId, tabId) &&
    !confirmedTabs.has(tabKey(environmentId, worktreeId, tabId))
  )
}

function restoredPaneKey(key: string, tabId: string, leafId: string | undefined): string {
  const restoredLeafId = leafId && restoredLeaves(key, tabId).has(leafId) ? leafId : undefined
  return `${key}\0${restoredLeafId ?? ''}`
}

/** A restored pane may name a leaf the host closed; reports about it wait until its attach confirms it. */
export function mirrorRestoredPaneAwaitsConfirmation(
  environmentId: string,
  worktreeId: string,
  tabId: string,
  leafId: string | undefined
): boolean {
  if (!isMirrorRestoredTerminalTab(environmentId, worktreeId, tabId)) {
    return false
  }
  const key = tabKey(environmentId, worktreeId, tabId)
  return settledPanes.get(restoredPaneKey(key, tabId, leafId)) !== 'proceed'
}

/** Why: a tab restored from the local mirror after a host restart may have been closed elsewhere; confirm it before any call names it. */
export async function confirmMirrorRestoredTerminal(args: {
  environmentId: string
  worktreeId: string
  tabId: string
  hostTabId: string
  leafId: string | undefined
  listHostTabs: () => Promise<RuntimeMobileSessionTabsResult>
}): Promise<MirrorRestoredTerminalAttach> {
  const { environmentId, worktreeId, tabId, hostTabId } = args
  if (!isMirrorRestoredTerminalTab(environmentId, worktreeId, tabId)) {
    return 'proceed'
  }
  const key = tabKey(environmentId, worktreeId, tabId)
  const restoredLeafId =
    args.leafId && restoredLeaves(key, tabId).has(args.leafId) ? args.leafId : undefined
  const paneKey = restoredPaneKey(key, tabId, args.leafId)
  const settled = settledPanes.get(paneKey)
  if (settled) {
    return settled
  }
  let snapshot: RuntimeMobileSessionTabsResult
  try {
    snapshot = await args.listHostTabs()
  } catch {
    return 'proceed'
  }
  const verdict = classifyMirrorRestoredTerminal(snapshot, hostTabId, restoredLeafId)
  if (verdict === 'unknown') {
    return 'proceed'
  }
  if (verdict === 'present' || verdict === 'leaf-gone') {
    confirmedTabs.add(key)
    const attach = verdict === 'present' ? 'proceed' : 'leaf-gone'
    settledPanes.set(paneKey, attach)
    return attach
  }
  settledPanes.set(paneKey, 'tab-gone')
  console.info(
    '[remote-runtime-pty] dropping mirror-restored terminal tab the host no longer has',
    {
      tabId,
      verdict
    }
  )
  // The host already closed it: local removal only, no session.tabs.close, no recently-closed entry.
  setTimeout(() => {
    useAppStore.getState().closeTab(tabId, {
      reason: 'pty-exit',
      remoteCloseOwnedByHost: true,
      captureRecentlyClosed: false
    })
  }, 0)
  return 'tab-gone'
}
