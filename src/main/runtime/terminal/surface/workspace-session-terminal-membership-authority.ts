import type { Tab, TabGroup } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import type {
  TerminalLayoutSnapshot,
  TerminalPaneLayoutNode
} from '../../../../shared/workspace-layout/terminal-tab-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { getRepoIdFromWorktreeId } from '../../../../shared/worktree/id'
import {
  collectAuthoritativeTerminalTabOwners,
  collectMembershipRewrites,
  rebaseIncarnationBindings,
  worktreeMatchesPrior,
  type MembershipRewrites
} from './workspace-session-membership-rewrites'
import { pruneTabGroupLayoutAfterRetirement } from './mobile-session-terminal-retirement'

function collectLeafIds(node: TerminalPaneLayoutNode | null, ids: Set<string>): void {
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

function layoutHasSameMembership(
  candidate: TerminalLayoutSnapshot,
  current: TerminalLayoutSnapshot
): boolean {
  const candidateIds = new Set<string>()
  const currentIds = new Set<string>()
  collectLeafIds(candidate.root, candidateIds)
  collectLeafIds(current.root, currentIds)
  return (
    candidateIds.size === currentIds.size &&
    [...candidateIds].every((leafId) => currentIds.has(leafId))
  )
}

function rebaseLayout(
  candidate: TerminalLayoutSnapshot | undefined,
  current: TerminalLayoutSnapshot | undefined
): TerminalLayoutSnapshot | undefined {
  if (!current) {
    return undefined
  }
  if (!candidate || !layoutHasSameMembership(candidate, current)) {
    return current
  }
  if (candidate.ptyIdsByLeafId === undefined && current.ptyIdsByLeafId === undefined) {
    return candidate
  }
  return {
    ...candidate,
    // Renderer metadata may move; PTY bindings remain host-authoritative.
    ptyIdsByLeafId: {
      ...candidate.ptyIdsByLeafId,
      ...current.ptyIdsByLeafId
    }
  }
}

function terminalUnifiedTabMatches(tab: Tab, terminalTabIds: ReadonlySet<string>): boolean {
  return (
    tab.contentType === 'terminal' &&
    (terminalTabIds.has(tab.id) || terminalTabIds.has(tab.entityId))
  )
}

function rebaseUnifiedTabs(
  candidate: readonly Tab[],
  current: readonly Tab[],
  terminalTabIds: ReadonlySet<string>
): Tab[] {
  const result = candidate.filter(
    (tab) => tab.contentType !== 'terminal' || terminalUnifiedTabMatches(tab, terminalTabIds)
  )
  const representedTerminalIds = new Set(
    result.flatMap((tab) => (tab.contentType === 'terminal' ? [tab.id, tab.entityId] : []))
  )
  for (const tab of current) {
    if (
      terminalUnifiedTabMatches(tab, terminalTabIds) &&
      !representedTerminalIds.has(tab.id) &&
      !representedTerminalIds.has(tab.entityId)
    ) {
      result.push(tab)
    }
  }
  return result
}

function rebaseTabGroups(
  groups: readonly TabGroup[],
  validTabIds: ReadonlySet<string>
): TabGroup[] {
  return groups.flatMap((group) => {
    const tabOrder = group.tabOrder.filter((tabId) => validTabIds.has(tabId))
    if (tabOrder.length === 0) {
      return []
    }
    const tabIds = new Set(tabOrder)
    const activeTabId =
      group.activeTabId && tabIds.has(group.activeTabId) ? group.activeTabId : (tabOrder[0] ?? null)
    const recentTabIds = group.recentTabIds?.filter((tabId) => tabIds.has(tabId))
    return [
      {
        ...group,
        tabOrder,
        activeTabId,
        // Keep empty explicitly or the group spread restores stale tab ids.
        ...(group.recentTabIds ? { recentTabIds: recentTabIds ?? [] } : {})
      }
    ]
  })
}

/** `rewrites`, when given, collects what the rebase changed beyond `incoming`. */
export function rebaseWorkspaceSessionTerminalMembership(
  incoming: WorkspaceSessionState,
  prior: WorkspaceSessionState | undefined,
  rewrites?: MembershipRewrites
): WorkspaceSessionState {
  if (!prior?.terminalTopologyRevisionByRepoId) {
    return incoming
  }
  let terminalTopologyRevisionByRepoId = incoming.terminalTopologyRevisionByRepoId
  let revisionChanged = false
  for (const [repoId, revision] of Object.entries(prior.terminalTopologyRevisionByRepoId)) {
    const merged = Math.max(revision, terminalTopologyRevisionByRepoId?.[repoId] ?? 0)
    if (merged !== terminalTopologyRevisionByRepoId?.[repoId]) {
      if (!revisionChanged) {
        terminalTopologyRevisionByRepoId = { ...incoming.terminalTopologyRevisionByRepoId }
        revisionChanged = true
      }
      terminalTopologyRevisionByRepoId![repoId] = merged
    }
  }
  const incomingTerminalLayoutsByTabId = incoming.terminalLayoutsByTabId ?? {}
  const priorTerminalLayoutsByTabId = prior.terminalLayoutsByTabId ?? {}
  if (
    incoming.tabsByWorktree === prior.tabsByWorktree &&
    incomingTerminalLayoutsByTabId === priorTerminalLayoutsByTabId &&
    incoming.unifiedTabs === prior.unifiedTabs &&
    incoming.tabGroups === prior.tabGroups &&
    incoming.tabGroupLayouts === prior.tabGroupLayouts &&
    incoming.activeTabIdByWorktree === prior.activeTabIdByWorktree &&
    incoming.terminalPtyIncarnationsByPaneKey === prior.terminalPtyIncarnationsByPaneKey
  ) {
    return revisionChanged ? { ...incoming, terminalTopologyRevisionByRepoId } : incoming
  }
  let tabsByWorktree: WorkspaceSessionState['tabsByWorktree'] | null = null
  let terminalLayoutsByTabId: WorkspaceSessionState['terminalLayoutsByTabId'] | null = null
  let unifiedTabs: NonNullable<WorkspaceSessionState['unifiedTabs']> | null = null
  let tabGroups: NonNullable<WorkspaceSessionState['tabGroups']> | null = null
  let tabGroupLayouts: NonNullable<WorkspaceSessionState['tabGroupLayouts']> | null = null
  let activeTabIdByWorktree: WorkspaceSessionState['activeTabIdByWorktree'] | null = null
  let includeUnifiedTabs = incoming.unifiedTabs !== undefined
  let includeTabGroups = incoming.tabGroups !== undefined
  let includeTabGroupLayouts = incoming.tabGroupLayouts !== undefined
  let rebasedMembership = false
  let authoritativeOwnersByTabId: Map<string, Set<string>> | null = null
  const rebased: { worktreeId: string; tabIds: string[] }[] = []
  const worktreeIds =
    incoming.tabsByWorktree === prior.tabsByWorktree
      ? Object.keys(prior.tabsByWorktree)
      : new Set([...Object.keys(prior.tabsByWorktree), ...Object.keys(incoming.tabsByWorktree)])
  for (const worktreeId of worktreeIds) {
    const repoId = getRepoIdFromWorktreeId(worktreeId)
    const revision = terminalTopologyRevisionByRepoId?.[repoId] ?? 0
    const priorRevision = prior.terminalTopologyRevisionByRepoId[repoId] ?? 0
    const incomingRevision = incoming.terminalTopologyRevisionByRepoId?.[repoId] ?? 0
    if (revision <= 0 || incomingRevision > priorRevision) {
      continue
    }
    if (worktreeMatchesPrior(worktreeId, incoming, prior)) {
      continue
    }
    if (!rebasedMembership) {
      rebasedMembership = true
      tabsByWorktree = { ...incoming.tabsByWorktree }
      terminalLayoutsByTabId = { ...incomingTerminalLayoutsByTabId }
      unifiedTabs = { ...incoming.unifiedTabs }
      tabGroups = { ...incoming.tabGroups }
      tabGroupLayouts = { ...incoming.tabGroupLayouts }
      activeTabIdByWorktree = { ...incoming.activeTabIdByWorktree }
    }
    const currentTabs = prior.tabsByWorktree[worktreeId] ?? []
    if (rewrites) {
      rebased.push({
        worktreeId,
        tabIds: [...currentTabs, ...(incoming.tabsByWorktree[worktreeId] ?? [])].map(
          (tab) => tab.id
        )
      })
    }
    const candidateTabsById = new Map(
      (incoming.tabsByWorktree[worktreeId] ?? []).map((tab) => [tab.id, tab])
    )
    const terminalTabIds = new Set(currentTabs.map((tab) => tab.id))
    const tabs = currentTabs.map((current) => {
      const candidate = candidateTabsById.get(current.id)
      return candidate ? { ...candidate, ptyId: current.ptyId } : current
    })
    for (const candidate of incoming.tabsByWorktree[worktreeId] ?? []) {
      if (!terminalTabIds.has(candidate.id)) {
        authoritativeOwnersByTabId ??= collectAuthoritativeTerminalTabOwners(
          worktreeIds,
          incoming,
          prior,
          terminalTopologyRevisionByRepoId
        )
        const owners = authoritativeOwnersByTabId.get(candidate.id)
        if (!owners || (owners.size === 1 && owners.has(worktreeId))) {
          delete terminalLayoutsByTabId![candidate.id]
        }
      }
    }
    for (const tabId of terminalTabIds) {
      const layout = rebaseLayout(
        incomingTerminalLayoutsByTabId[tabId],
        priorTerminalLayoutsByTabId[tabId]
      )
      if (layout) {
        terminalLayoutsByTabId![tabId] = layout
      } else {
        delete terminalLayoutsByTabId![tabId]
      }
    }
    const rebasedUnifiedTabs = rebaseUnifiedTabs(
      incoming.unifiedTabs?.[worktreeId] ?? [],
      prior.unifiedTabs?.[worktreeId] ?? [],
      terminalTabIds
    )
    // Why: writing empty rows for a workspace the window dropped kept removed workspaces on disk forever.
    if (
      tabs.length === 0 &&
      rebasedUnifiedTabs.length === 0 &&
      !Object.hasOwn(incoming.tabsByWorktree, worktreeId)
    ) {
      // Rebasing left nothing valid, so any incoming record here is rejected too.
      delete unifiedTabs![worktreeId]
      delete tabGroups![worktreeId]
      delete tabGroupLayouts![worktreeId]
      delete activeTabIdByWorktree![worktreeId]
      continue
    }
    if (includeUnifiedTabs || rebasedUnifiedTabs.length > 0) {
      unifiedTabs![worktreeId] = rebasedUnifiedTabs
      includeUnifiedTabs = true
    }
    const validTabIds = new Set([...terminalTabIds, ...rebasedUnifiedTabs.map((tab) => tab.id)])
    const rebasedGroups = rebaseTabGroups(
      incoming.tabGroups?.[worktreeId] ?? prior.tabGroups?.[worktreeId] ?? [],
      validTabIds
    )
    if (includeTabGroups || rebasedGroups.length > 0) {
      tabGroups![worktreeId] = rebasedGroups
      includeTabGroups = true
    }
    const rebasedGroupLayout = pruneTabGroupLayoutAfterRetirement(
      incoming.tabGroupLayouts?.[worktreeId] ?? prior.tabGroupLayouts?.[worktreeId],
      new Set(rebasedGroups.map((group) => group.id))
    )
    if (rebasedGroupLayout) {
      tabGroupLayouts![worktreeId] = rebasedGroupLayout
      includeTabGroupLayouts = true
    } else {
      delete tabGroupLayouts![worktreeId]
    }
    if (!validTabIds.has(activeTabIdByWorktree![worktreeId] ?? '')) {
      activeTabIdByWorktree![worktreeId] =
        (prior.activeTabIdByWorktree?.[worktreeId] &&
        validTabIds.has(prior.activeTabIdByWorktree[worktreeId] ?? '')
          ? prior.activeTabIdByWorktree[worktreeId]
          : (rebasedGroups[0]?.activeTabId ?? tabs[0]?.id)) ?? null
    }
    tabsByWorktree![worktreeId] = tabs
  }
  const next: WorkspaceSessionState =
    rebasedMembership || revisionChanged
      ? {
          ...incoming,
          terminalTopologyRevisionByRepoId,
          ...(rebasedMembership
            ? {
                tabsByWorktree: tabsByWorktree!,
                terminalLayoutsByTabId: terminalLayoutsByTabId!,
                activeTabIdByWorktree: activeTabIdByWorktree!,
                ...(includeUnifiedTabs ? { unifiedTabs: unifiedTabs! } : {}),
                ...(includeTabGroups ? { tabGroups: tabGroups! } : {}),
                ...(includeTabGroupLayouts ? { tabGroupLayouts: tabGroupLayouts! } : {})
              }
            : {})
        }
      : incoming
  if (!rebasedMembership) {
    return next
  }
  const rebasedIncarnations = rebaseIncarnationBindings(next, prior)
  const rebasedNext =
    rebasedIncarnations === next.terminalPtyIncarnationsByPaneKey
      ? next
      : { ...next, terminalPtyIncarnationsByPaneKey: rebasedIncarnations }
  if (rewrites && (rebased.length > 0 || rebasedNext !== next)) {
    collectMembershipRewrites(incoming, rebasedNext, rebased, rewrites)
  }
  return rebasedNext
}
