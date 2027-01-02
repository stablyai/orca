// Collects per-window terminal pane status members so each window's RendererStatusReplica
// reconciles only its own touched workspaces without scanning unrelated windows.

import {
  isTerminalLeafId,
  makePaneKey,
  parsePaneKey
} from '#shared/workspace-layout/stable-pane-id'
import { hasValidMobileTerminalTabIdentity } from '../session-lifecycle/projection/mobile-terminal-tab-pane-key'
import type {
  RuntimeMobileSessionTabsSnapshot,
  RuntimeSyncWindowGraph
} from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type {
  MainRowStatusMembersCollector,
  MainRowStatusMembersContext
} from './main-row-status-members'
import type { RendererStatusMember } from './renderer-status-replica'
import {
  boundRendererPtyId,
  storedTabStatusMember,
  terminalTabStatusPaneKey
} from './terminal-tab-status-member'
import type { WindowStatusReplicaPool } from './window-status-replica-pool'

type AcceptedMobileSnapshotStamp = {
  publicationEpoch: string
  rendererVersion: number
}

type WindowStatusMembershipHost = {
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

function collectWindowGraphWorktrees(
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

type CollectedStatusMembers = {
  members: Map<string, RendererStatusMember>
  /** Workspaces whose collected members replace the ones the window's replica holds. */
  reconciled: Set<string>
  /** Changed workspaces no step has answered for yet; they keep the members the replica holds. */
  retained: Set<string>
}

function retainChangedWorktrees(
  host: WindowStatusMembershipHost,
  scopedWorktrees: ReadonlySet<string> | null,
  { reconciled, retained }: CollectedStatusMembers
): void {
  for (const worktreeId of host.changedMobileWorktrees) {
    if (
      !scopedWorktrees ||
      scopedWorktrees.has(worktreeId) ||
      host.pool.hasWorktree(host.windowId, worktreeId)
    ) {
      reconciled.add(worktreeId)
      retained.add(worktreeId)
    }
  }
}

/** Members from the rows the window itself published, where main accepted exactly that version. */
function collectPublishedMembers(
  host: WindowStatusMembershipHost,
  { members, reconciled, retained }: CollectedStatusMembers
): void {
  for (const snapshot of host.graph.mobileSessionTabs ?? []) {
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
      if (tab.type !== 'terminal' || !storedIds.has(tab.id)) {
        continue
      }
      const paneKey = terminalTabStatusPaneKey(snapshot.worktree, tab)
      if (paneKey === null) {
        continue
      }
      members.set(paneKey, {
        paneKey,
        leafId: tab.leafId,
        worktreeId: snapshot.worktree,
        rendererPtyId: boundRendererPtyId(host.rawBindings, paneKey, tab.ptyId ?? null),
        statusSuppressionTitle: tab.statusSuppressionTitle ?? ''
      })
    }
  }
}

/** Members from main's own rows, for a window the main-row collector does not serve. */
function collectMainWrittenMembers(
  host: WindowStatusMembershipHost,
  scopedWorktrees: Set<string> | null,
  { members, reconciled, retained }: CollectedStatusMembers
): void {
  const { rawBindings, changedMobileWorktrees, fromMap } = host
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
  for (const worktreeId of scopedWorktrees ?? host.allStoredWorktreeIds()) {
    const stored = host.getStoredSnapshot(worktreeId)
    if (!stored || !host.mainWrites(worktreeId)) {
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
      if (tab.type !== 'terminal') {
        continue
      }
      const paneKey = terminalTabStatusPaneKey(worktreeId, tab)
      if (paneKey === null) {
        continue
      }
      const paneTitle = host.getLeafPaneTitle(tab.parentTabId, tab.leafId)
      members.set(paneKey, storedTabStatusMember(paneKey, worktreeId, tab, paneTitle, rawBindings))
    }
  }
}

/** Members the replica already holds, for the changed workspaces' panes that main's rows still list. */
function keepRetainedMembers(
  host: WindowStatusMembershipHost,
  { members, retained }: CollectedStatusMembers
): void {
  for (const worktreeId of retained) {
    const stored = host.getStoredSnapshot(worktreeId)
    const storedKeys = new Set<string>(
      stored?.tabs.flatMap((tab) =>
        tab.type === 'terminal' &&
        isTerminalLeafId(tab.leafId) &&
        hasValidMobileTerminalTabIdentity(tab)
          ? [makePaneKey(tab.parentTabId, tab.leafId)]
          : []
      )
    )
    for (const member of host.pool.membersForWorktree(host.windowId, worktreeId)) {
      if (storedKeys.has(member.paneKey)) {
        members.set(member.paneKey, {
          ...member,
          rendererPtyId: boundRendererPtyId(host.rawBindings, member.paneKey, member.rendererPtyId)
        })
      }
    }
  }
}

export function collectWindowStatusMembers(host: WindowStatusMembershipHost): {
  members: Map<string, RendererStatusMember>
  reconciled: Set<string>
} {
  const scopedWorktrees = host.isAuthoritative
    ? null
    : collectWindowGraphWorktrees(host.graph, host.getLeafWorktreeId)
  const collected: CollectedStatusMembers = {
    members: new Map(),
    reconciled: new Set(),
    retained: new Set()
  }
  const { members, reconciled, retained } = collected
  retainChangedWorktrees(host, scopedWorktrees, collected)
  collectPublishedMembers(host, collected)
  if (!scopedWorktrees && host.mainRowCollector && host.mainRowContext) {
    host.mainRowCollector.collect(
      host.mainRowContext,
      members,
      reconciled,
      retained,
      host.rawBindings,
      host.changedMobileWorktrees,
      host.boundWorktrees
    )
  } else {
    collectMainWrittenMembers(host, scopedWorktrees, collected)
  }
  keepRetainedMembers(host, collected)
  return { members, reconciled }
}
