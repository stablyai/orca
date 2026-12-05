import type { RuntimeMobileSessionTabsResult } from '../../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { parseRemoteRuntimePtyId } from '../../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { collectTerminalLayoutPaneLeafIds } from '../../../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import { isWebTerminalSurfaceTabId } from '../../../../../../shared/workspace-layout/terminal-surface-id'
import { useAppStore } from '../../../../store/index'
import { getRuntimeEnvironmentRevision } from '../../../rpc/environment-revisions/runtime-environment-revision'
import { classifyMirrorRestoredTerminal } from './mirror-restored-terminal-verdict'

export type MirrorRestoredTerminalAttach = 'proceed' | 'tab-gone' | 'leaf-gone'
export type MirrorRestoredTabOutcome = 'confirmed' | 'gone' | 'released'

// 'unverified': the host gave no verdict, so the pane attached as before and its next attach reads the host again.
type PaneState = MirrorRestoredTerminalAttach | 'unverified'

const rendererBootAt = Date.now()
const tabOutcomes = new Map<string, MirrorRestoredTabOutcome>()
const tabOutcomeWaiters = new Map<string, Set<(outcome: MirrorRestoredTabOutcome) => void>>()
const paneStates = new Map<string, PaneState>()
const restoredLeavesByTab = new Map<string, ReadonlySet<string>>()
const hostClosedLeavesByTab = new Map<string, ReadonlySet<string>>()
const noLeaves: ReadonlySet<string> = new Set()

// A verdict holds only for the pairing that gave it; a re-pair may reach a host without this tab.
function tabKey(environmentId: string, worktreeId: string, tabId: string): string {
  const revision = getRuntimeEnvironmentRevision(environmentId) ?? ''
  return `${environmentId}\0${revision}\0${worktreeId}\0${tabId}`
}

// Only web-terminal surface tabs reach confirmation, so only they may qualify; others keep today's behavior.
function isMirrorRestoredTerminalTab(
  environmentId: string,
  worktreeId: string,
  tabId: string
): boolean {
  if (!isWebTerminalSurfaceTabId(tabId)) {
    return false
  }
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

function restoredPaneKey(key: string, tabId: string, leafId: string | undefined): string {
  const restoredLeafId = leafId && restoredLeaves(key, tabId).has(leafId) ? leafId : undefined
  return `${key}\0${restoredLeafId ?? ''}`
}

function settleTab(key: string, outcome: MirrorRestoredTabOutcome): void {
  if (tabOutcomes.get(key) === 'gone') {
    return
  }
  tabOutcomes.set(key, outcome)
  const waiters = tabOutcomeWaiters.get(key)
  tabOutcomeWaiters.delete(key)
  for (const resolve of waiters ?? []) {
    resolve(outcome)
  }
}

export function mirrorRestoredTerminalAwaitsConfirmation(
  environmentId: string,
  worktreeId: string,
  tabId: string
): boolean {
  return (
    isMirrorRestoredTerminalTab(environmentId, worktreeId, tabId) &&
    !tabOutcomes.has(tabKey(environmentId, worktreeId, tabId))
  )
}

/** Resolves once the tab's first host read on the current pairing settles. */
export function waitForMirrorRestoredTabOutcome(
  environmentId: string,
  worktreeId: string,
  tabId: string
): Promise<MirrorRestoredTabOutcome> {
  const key = tabKey(environmentId, worktreeId, tabId)
  const settled = tabOutcomes.get(key)
  if (settled) {
    return Promise.resolve(settled)
  }
  return new Promise((resolve) => {
    const waiters = tabOutcomeWaiters.get(key) ?? new Set()
    waiters.add(resolve)
    tabOutcomeWaiters.set(key, waiters)
  })
}

/** Restored leaves a confirming host read did not list; a push must not name them. */
export function mirrorRestoredLeavesClosedOnHost(
  environmentId: string,
  worktreeId: string,
  tabId: string
): ReadonlySet<string> {
  return hostClosedLeavesByTab.get(tabKey(environmentId, worktreeId, tabId)) ?? noLeaves
}

/** The attach path reads the host first for a restored pane that has no settled verdict yet. */
export function mirrorRestoredPaneNeedsHostRead(
  environmentId: string,
  worktreeId: string,
  tabId: string,
  leafId: string | undefined
): boolean {
  if (!isMirrorRestoredTerminalTab(environmentId, worktreeId, tabId)) {
    return false
  }
  const key = tabKey(environmentId, worktreeId, tabId)
  return paneStates.get(restoredPaneKey(key, tabId, leafId)) !== 'proceed'
}

/** A restored pane may name a leaf the host closed; reports about it wait until its first host read. */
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
  const state = paneStates.get(restoredPaneKey(key, tabId, leafId))
  return state !== 'proceed' && state !== 'unverified'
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
  const settled = paneStates.get(paneKey)
  if (settled && settled !== 'unverified') {
    return settled
  }
  // No verdict: attach as before and release the push/report gates; a later attach asks the host again.
  const release = (): MirrorRestoredTerminalAttach => {
    paneStates.set(paneKey, 'unverified')
    settleTab(key, 'released')
    return 'proceed'
  }
  let snapshot: RuntimeMobileSessionTabsResult
  try {
    snapshot = await args.listHostTabs()
  } catch {
    return release()
  }
  // A re-pair during the read leaves its answer's host unknown.
  if (tabKey(environmentId, worktreeId, tabId) !== key) {
    return release()
  }
  const verdict = classifyMirrorRestoredTerminal(snapshot, hostTabId, restoredLeafId)
  if (verdict === 'unknown') {
    return release()
  }
  if (verdict === 'present' || verdict === 'leaf-gone') {
    const attach = verdict === 'present' ? 'proceed' : 'leaf-gone'
    paneStates.set(paneKey, attach)
    const closed = [...restoredLeaves(key, tabId)].filter(
      (leaf) => classifyMirrorRestoredTerminal(snapshot, hostTabId, leaf) === 'leaf-gone'
    )
    if (closed.length > 0) {
      hostClosedLeavesByTab.set(
        key,
        new Set([...(hostClosedLeavesByTab.get(key) ?? []), ...closed])
      )
    }
    settleTab(key, 'confirmed')
    return attach
  }
  paneStates.set(paneKey, 'tab-gone')
  settleTab(key, 'gone')
  console.info(
    '[remote-runtime-pty] dropping mirror-restored terminal tab the host no longer has',
    {
      tabId,
      verdict
    }
  )
  // The host already closed it: local removal only, no session.tabs.close, no recently-closed entry.
  setTimeout(() => {
    // A re-pair before this runs may have restored the same id from another host; that tab is not proven closed.
    if (tabKey(environmentId, worktreeId, tabId) !== key) {
      return
    }
    useAppStore.getState().closeTab(tabId, {
      reason: 'pty-exit',
      remoteCloseOwnedByHost: true,
      captureRecentlyClosed: false
    })
  }, 0)
  return 'tab-gone'
}
