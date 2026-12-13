// Collects per-window terminal pane status members so each window's RendererStatusReplica
// reconciles only its own touched workspaces without scanning unrelated windows.

import {
  isTerminalLeafId,
  makePaneKey,
  parsePaneKey
} from '../../../shared/workspace-layout/stable-pane-id'
import { isValidTerminalTabId } from '../../../shared/workspace-layout/terminal-surfaces/terminal-tab-id'
import { warnInvalidMobileTerminalTab } from '../session-lifecycle/projection/mobile-terminal-tab-pane-key'
import type {
  RuntimeMobileSessionTabsSnapshot,
  RuntimeSyncWindowGraph
} from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { isTabWide } from '../session-tabs/layout/main-session-tab-rows'
import type {
  MainRowStatusMembersCollector,
  MainRowStatusMembersContext
} from './main-row-status-members'
import type { RendererStatusMember } from './renderer-status-replica'
import type { WindowStatusReplicaPool } from './window-status-replica-pool'

export type AcceptedMobileSnapshotStamp = {
  publicationEpoch: string
  rendererVersion: number
}

export type WindowStatusMembershipHost = {
  pool: WindowStatusReplicaPool
  windowId: number
  isAuthoritative: boolean
  graph: RuntimeSyncWindowGraph
  rawBindings: ReadonlyMap<string, string | null>
  changedMobileWorktrees: ReadonlySet<string>
  fromMap: Map<string, RuntimeMobileSessionTabsSnapshot>
  mainWrites: (worktreeId: string) => boolean
  getLeafWorktreeId: (tabId: string, leafId: string) => string | undefined
  getLeafPaneTitle: (tabId: string, leafId: string) => string | undefined
  getStoredSnapshot: (worktreeId: string) => RuntimeMobileSessionTabsSnapshot | undefined
  getAcceptedStamp: (worktreeId: string) => AcceptedMobileSnapshotStamp | undefined
  allStoredWorktreeIds: () => Iterable<string>
  mainRowCollector?: MainRowStatusMembersCollector
  mainRowContext?: MainRowStatusMembersContext
  boundWorktrees?: ReadonlySet<string>
}

export function collectWindowGraphWorktrees(
  graph: RuntimeSyncWindowGraph,
  getLeafWorktreeId: (tabId: string, leafId: string) => string | undefined
): Set<string> {
  const worktrees = new Set<string>()
  for (const leaf of graph.leaves) {
    worktrees.add(leaf.worktreeId)
  }
  for (const tab of graph.tabs) {
    worktrees.add(tab.worktreeId)
  }
  for (const mount of graph.mountedLeaves ?? []) {
    const worktreeId = getLeafWorktreeId(mount.tabId, mount.leafId)
    if (worktreeId) {
      worktrees.add(worktreeId)
    }
  }
  for (const snapshot of graph.mobileSessionTabs ?? []) {
    worktrees.add(snapshot.worktree)
  }
  for (const worktreeId of graph.unchangedMobileSessionWorktrees ?? []) {
    worktrees.add(worktreeId)
  }
  for (const worktreeId of Object.keys(graph.viewByWorkspace ?? {})) {
    worktrees.add(worktreeId)
  }
  return worktrees
}

export function collectWindowStatusMembers(host: WindowStatusMembershipHost): {
  members: Map<string, RendererStatusMember>
  reconciled: Set<string>
} {
  const {
    pool,
    windowId,
    isAuthoritative,
    graph,
    rawBindings,
    changedMobileWorktrees,
    fromMap,
    mainWrites
  } = host
  const scopedWorktrees = isAuthoritative
    ? null
    : collectWindowGraphWorktrees(graph, host.getLeafWorktreeId)
  const members = new Map<string, RendererStatusMember>()
  const reconciled = new Set<string>()
  const retained = new Set<string>()
  for (const worktreeId of changedMobileWorktrees) {
    if (
      !scopedWorktrees ||
      scopedWorktrees.has(worktreeId) ||
      pool.hasWorktree(windowId, worktreeId)
    ) {
      reconciled.add(worktreeId)
      retained.add(worktreeId)
    }
  }
  for (const snapshot of graph.mobileSessionTabs ?? []) {
    if (!reconciled.has(snapshot.worktree)) {
      continue
    }
    retained.delete(snapshot.worktree)
    const accepted = host.getAcceptedStamp(snapshot.worktree)
    if (
      !accepted ||
      accepted.publicationEpoch !== snapshot.publicationEpoch ||
      accepted.rendererVersion !== snapshot.snapshotVersion
    ) {
      if (accepted) {
        reconciled.delete(snapshot.worktree)
      }
      continue
    }
    const storedIds = new Set(host.getStoredSnapshot(snapshot.worktree)?.tabs.map((tab) => tab.id))
    for (const tab of snapshot.tabs) {
      if (tab.type !== 'terminal' || !storedIds.has(tab.id) || !isTerminalLeafId(tab.leafId)) {
        continue
      }
      if (!isValidTerminalTabId(tab.parentTabId)) {
        warnInvalidMobileTerminalTab('session-graph', snapshot.worktree, tab)
        continue
      }
      const paneKey = makePaneKey(tab.parentTabId, tab.leafId)
      members.set(paneKey, {
        paneKey,
        leafId: tab.leafId,
        worktreeId: snapshot.worktree,
        rendererPtyId: rawBindings.has(paneKey) ? rawBindings.get(paneKey)! : (tab.ptyId ?? null),
        statusSuppressionTitle: tab.statusSuppressionTitle ?? ''
      })
    }
  }
  if (!scopedWorktrees && host.mainRowCollector && host.mainRowContext) {
    host.mainRowCollector.collect(
      host.mainRowContext,
      members,
      reconciled,
      retained,
      rawBindings,
      changedMobileWorktrees,
      host.boundWorktrees
    )
  } else {
    const boundTabIds = new Set(
      [...rawBindings.keys()].flatMap((paneKey) => parsePaneKey(paneKey)?.tabId ?? [])
    )
    // Secondary windows send only changed snapshots/views, so background workspaces they own
    // keep their fromMap membership until the window itself drops; also refresh any changed ones.
    if (scopedWorktrees) {
      for (const worktreeId of changedMobileWorktrees) {
        if (fromMap.has(worktreeId)) {
          scopedWorktrees.add(worktreeId)
        }
      }
    }
    const candidateWorktrees = scopedWorktrees ?? host.allStoredWorktreeIds()
    for (const worktreeId of candidateWorktrees) {
      const stored = host.getStoredSnapshot(worktreeId)
      if (!stored || !mainWrites(worktreeId)) {
        continue
      }
      const changed =
        changedMobileWorktrees.has(worktreeId) ||
        fromMap.get(worktreeId) !== stored ||
        stored.tabs.some((tab) => tab.type === 'terminal' && boundTabIds.has(tab.parentTabId))
      if (!changed) {
        continue
      }
      fromMap.set(worktreeId, stored)
      reconciled.add(worktreeId)
      retained.delete(worktreeId)
      for (const tab of stored.tabs) {
        if (tab.type !== 'terminal' || !isTerminalLeafId(tab.leafId)) {
          continue
        }
        if (!isValidTerminalTabId(tab.parentTabId)) {
          warnInvalidMobileTerminalTab('session-graph', worktreeId, tab)
          continue
        }
        const paneKey = makePaneKey(tab.parentTabId, tab.leafId)
        const leafTitle =
          host.getLeafPaneTitle(tab.parentTabId, tab.leafId)?.trim() ||
          tab.parentLayout?.titlesByLeafId?.[tab.leafId]?.trim()
        members.set(paneKey, {
          paneKey,
          leafId: tab.leafId,
          worktreeId,
          rendererPtyId: rawBindings.has(paneKey) ? rawBindings.get(paneKey)! : (tab.ptyId ?? null),
          // What hides a Claude management title's status, as the window's rows named it.
          statusSuppressionTitle: leafTitle || (isTabWide(tab) ? tab.title : '')
        })
      }
    }
  }
  for (const worktreeId of retained) {
    const stored = host.getStoredSnapshot(worktreeId)
    const storedKeys = new Set<string>(
      stored?.tabs.flatMap((tab) =>
        tab.type === 'terminal' &&
        isTerminalLeafId(tab.leafId) &&
        isValidTerminalTabId(tab.parentTabId)
          ? [makePaneKey(tab.parentTabId, tab.leafId)]
          : []
      )
    )
    for (const member of pool.membersForWorktree(windowId, worktreeId)) {
      if (storedKeys.has(member.paneKey)) {
        members.set(member.paneKey, {
          ...member,
          rendererPtyId: rawBindings.has(member.paneKey)
            ? rawBindings.get(member.paneKey)!
            : member.rendererPtyId
        })
      }
    }
  }
  return { members, reconciled }
}
