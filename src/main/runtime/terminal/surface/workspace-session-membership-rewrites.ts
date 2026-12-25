// What the Store's terminal-membership rebase changed beyond the session it was given, for writers that report their workspaces.

import { structuralValuesEqualIgnoringUndefined } from '../../../../shared/collections/structural-value-equality'
import type { TerminalPaneLayoutNode } from '../../../../shared/workspace-layout/terminal-tab-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { getRepoIdFromWorktreeId } from '../../../../shared/worktree/id'

export function collectLeafIds(node: TerminalPaneLayoutNode | null, ids: Set<string>): void {
  if (!node) {
    return
  }
  if (node.type === 'leaf') {
    ids.add(node.leafId)
    return
  }
  collectLeafIds(node.first, ids)
  collectLeafIds(node.second, ids)
}

const tabIdsByWorktreeMap = new WeakMap<
  WorkspaceSessionState['tabsByWorktree'],
  ReadonlySet<string>
>()

function terminalTabIdsOf(
  tabsByWorktree: WorkspaceSessionState['tabsByWorktree']
): ReadonlySet<string> {
  let ids = tabIdsByWorktreeMap.get(tabsByWorktree)
  if (!ids) {
    const next = new Set<string>()
    for (const tabs of Object.values(tabsByWorktree)) {
      for (const tab of tabs) {
        next.add(tab.id)
      }
    }
    tabIdsByWorktreeMap.set(tabsByWorktree, next)
    ids = next
  }
  return ids
}

/** Retain incarnation bindings for still-live tabs/leaves, preserving reference when unchanged. */
export function rebaseIncarnationBindings(
  session: WorkspaceSessionState,
  prior: WorkspaceSessionState
): Record<string, string> | undefined {
  const sameSource =
    session.terminalPtyIncarnationsByPaneKey === prior.terminalPtyIncarnationsByPaneKey
  const merged = sameSource
    ? session.terminalPtyIncarnationsByPaneKey
    : {
        ...session.terminalPtyIncarnationsByPaneKey,
        ...prior.terminalPtyIncarnationsByPaneKey
      }
  if (!merged) {
    return undefined
  }
  const entries = Object.entries(merged)
  if (entries.length === 0) {
    return session.terminalPtyIncarnationsByPaneKey !== undefined &&
      prior.terminalPtyIncarnationsByPaneKey !== undefined
      ? session.terminalPtyIncarnationsByPaneKey
      : undefined
  }
  const presentTabIds = terminalTabIdsOf(session.tabsByWorktree)
  const leafIdsByTabId = new Map<string, Set<string>>()
  const retained: Record<string, string> = {}
  let retainedCount = 0
  let droppedAny = false
  for (const [paneKey, incarnationId] of entries) {
    const separator = paneKey.lastIndexOf(':')
    if (separator < 1) {
      droppedAny = true
      continue
    }
    const tabId = paneKey.slice(0, separator)
    if (!presentTabIds.has(tabId)) {
      droppedAny = true
      continue
    }
    const layout = session.terminalLayoutsByTabId[tabId]
    if (layout) {
      let leafIds = leafIdsByTabId.get(tabId)
      if (!leafIds) {
        leafIds = new Set<string>()
        collectLeafIds(layout.root, leafIds)
        leafIdsByTabId.set(tabId, leafIds)
      }
      if (!leafIds.has(paneKey.slice(separator + 1))) {
        droppedAny = true
        continue
      }
    }
    retained[paneKey] = incarnationId
    retainedCount += 1
  }
  if (sameSource && !droppedAny) {
    return session.terminalPtyIncarnationsByPaneKey
  }
  return retainedCount > 0 ? retained : undefined
}

/** True when every membership-relevant field for `worktreeId` is reference-identical to `prior`. */
export function worktreeMatchesPrior(
  worktreeId: string,
  incoming: WorkspaceSessionState,
  prior: WorkspaceSessionState
): boolean {
  const priorTabs = prior.tabsByWorktree[worktreeId]
  if (
    incoming.tabsByWorktree[worktreeId] !== priorTabs ||
    incoming.unifiedTabs?.[worktreeId] !== prior.unifiedTabs?.[worktreeId] ||
    incoming.tabGroups?.[worktreeId] !== prior.tabGroups?.[worktreeId] ||
    incoming.tabGroupLayouts?.[worktreeId] !== prior.tabGroupLayouts?.[worktreeId] ||
    incoming.activeTabIdByWorktree?.[worktreeId] !== prior.activeTabIdByWorktree?.[worktreeId]
  ) {
    return false
  }
  const incomingLayouts = incoming.terminalLayoutsByTabId ?? {}
  const priorLayouts = prior.terminalLayoutsByTabId ?? {}
  if (incomingLayouts !== priorLayouts && priorTabs) {
    for (const tab of priorTabs) {
      if (incomingLayouts[tab.id] !== priorLayouts[tab.id]) {
        return false
      }
    }
  }
  return true
}

/** Map each terminal tab id to the worktrees that authoritatively own it in the rebased session. */
export function collectAuthoritativeTerminalTabOwners(
  worktreeIds: Iterable<string>,
  incoming: WorkspaceSessionState,
  prior: WorkspaceSessionState,
  terminalTopologyRevisionByRepoId: Record<string, number> | undefined
): Map<string, Set<string>> {
  const ownersByTabId = new Map<string, Set<string>>()
  for (const worktreeId of worktreeIds) {
    const repoId = getRepoIdFromWorktreeId(worktreeId)
    const revision = terminalTopologyRevisionByRepoId?.[repoId] ?? 0
    const priorRevision = prior.terminalTopologyRevisionByRepoId?.[repoId] ?? 0
    const incomingRevision = incoming.terminalTopologyRevisionByRepoId?.[repoId] ?? 0
    const authoritativeTabs =
      revision > 0 && incomingRevision <= priorRevision
        ? prior.tabsByWorktree[worktreeId]
        : incoming.tabsByWorktree[worktreeId]
    if (!authoritativeTabs) {
      continue
    }
    for (const tab of authoritativeTabs) {
      let owners = ownersByTabId.get(tab.id)
      if (!owners) {
        owners = new Set<string>()
        ownersByTabId.set(tab.id, owners)
      }
      owners.add(worktreeId)
    }
  }
  return ownersByTabId
}

/** What a rebase changed beyond its input: worktrees whose records it rewrote, and terminal tabs whose pane incarnations it changed. `whole`: a change it can't place. */
export type MembershipRewrites = { worktreeIds: Set<string>; tabIds: Set<string>; whole: boolean }

const differs = (left: unknown, right: unknown): boolean =>
  left !== right && !structuralValuesEqualIgnoringUndefined(left, right)

export function collectMembershipRewrites(
  incoming: WorkspaceSessionState,
  next: WorkspaceSessionState,
  rebased: readonly { worktreeId: string; tabIds: readonly string[] }[],
  rewrites: MembershipRewrites
): void {
  for (const { worktreeId, tabIds } of rebased) {
    // activeTabIdByWorktree is a partition-wide view selection copied whole by mergePartitionSlice on every partial reload.
    if (
      differs(next.tabsByWorktree[worktreeId], incoming.tabsByWorktree[worktreeId]) ||
      differs(next.unifiedTabs?.[worktreeId], incoming.unifiedTabs?.[worktreeId]) ||
      differs(next.tabGroups?.[worktreeId], incoming.tabGroups?.[worktreeId]) ||
      differs(next.tabGroupLayouts?.[worktreeId], incoming.tabGroupLayouts?.[worktreeId]) ||
      tabIds.some((tabId) =>
        differs(next.terminalLayoutsByTabId[tabId], incoming.terminalLayoutsByTabId?.[tabId])
      )
    ) {
      rewrites.worktreeIds.add(worktreeId)
    }
  }
  const before = incoming.terminalPtyIncarnationsByPaneKey ?? {}
  const after = next.terminalPtyIncarnationsByPaneKey ?? {}
  for (const paneKey of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (before[paneKey] !== after[paneKey]) {
      rewrites.tabIds.add(paneKey.slice(0, Math.max(paneKey.lastIndexOf(':'), 0)))
    }
  }
}
