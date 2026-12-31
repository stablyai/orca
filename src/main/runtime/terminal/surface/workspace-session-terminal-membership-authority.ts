import type {
  Tab,
  TabGroup,
  TabGroupLayoutNode
} from '#shared/workspace-layout/tab-groups/tab-types'
import type {
  TerminalLayoutSnapshot,
  TerminalTab
} from '#shared/workspace-layout/terminal-tab-types'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import {
  collectAuthoritativeTerminalTabOwners,
  collectLeafIds,
  collectMembershipRewrites,
  rebaseIncarnationBindings,
  worktreeMatchesPrior,
  type MembershipRewrites
} from './workspace-session-membership-rewrites'
import { pruneTabGroupLayoutAfterRetirement } from './mobile-session-terminal-retirement'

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
    const recentTabIds = group.recentTabIds?.filter((tabId) => tabIds.has(tabId))
    const activeTabId =
      group.activeTabId && tabIds.has(group.activeTabId)
        ? group.activeTabId
        : (recentTabIds?.at(-1) ?? tabOrder[0] ?? null)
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

type TopologyRevisions = WorkspaceSessionState['terminalTopologyRevisionByRepoId']

/** The higher revision per repo; `incoming` itself when none of them is raised. */
function mergeTopologyRevisions(
  incoming: TopologyRevisions,
  prior: NonNullable<TopologyRevisions>
): TopologyRevisions {
  let raised: TopologyRevisions
  for (const [repoId, priorRevision] of Object.entries(prior)) {
    const revision = Math.max(priorRevision, incoming?.[repoId] ?? 0)
    if (revision !== incoming?.[repoId]) {
      raised ??= { ...incoming }
      raised[repoId] = revision
    }
  }
  return raised ?? incoming
}

function setOrDelete<T>(map: Record<string, T>, key: string, value: T | undefined): void {
  if (value === undefined) {
    delete map[key]
  } else {
    map[key] = value
  }
}

function omitIfNewAndEmpty<T>(
  rows: T[],
  incoming: Record<string, T[]> | undefined,
  worktreeId: string
): T[] | undefined {
  return rows.length > 0 || Object.hasOwn(incoming ?? {}, worktreeId) ? rows : undefined
}

type LayoutsByTabId = WorkspaceSessionState['terminalLayoutsByTabId']

/** Panes follow `prior`. A terminal it lacks loses its layout, unless another workspace owns that terminal. */
function rebaseWorkspaceLayouts(
  layouts: LayoutsByTabId,
  worktreeId: string,
  incoming: WorkspaceSessionState,
  prior: WorkspaceSessionState,
  isOwnedElsewhere: (tabId: string, worktreeId: string) => boolean
): void {
  const priorTabIds = new Set(prior.tabsByWorktree[worktreeId]?.map((tab) => tab.id))
  for (const { id } of incoming.tabsByWorktree[worktreeId] ?? []) {
    if (!priorTabIds.has(id) && !isOwnedElsewhere(id, worktreeId)) {
      delete layouts[id]
    }
  }
  for (const tabId of priorTabIds) {
    const layout = rebaseLayout(
      incoming.terminalLayoutsByTabId?.[tabId],
      prior.terminalLayoutsByTabId?.[tabId]
    )
    setOrDelete(layouts, tabId, layout)
  }
}

type WorkspaceEntries = {
  tabs?: TerminalTab[]
  unifiedTabs?: Tab[]
  groups?: TabGroup[]
  groupLayout?: TabGroupLayoutNode
  activeTabId?: string | null
}

/** Terminals and their processes follow `prior`; titles, groups and selection follow `incoming` where still valid. An absent field means no entry for this workspace. */
function rebaseWorkspaceEntries(
  worktreeId: string,
  incoming: WorkspaceSessionState,
  prior: WorkspaceSessionState
): WorkspaceEntries {
  const incomingTabsById = new Map(
    (incoming.tabsByWorktree[worktreeId] ?? []).map((tab) => [tab.id, tab])
  )
  const tabs = (prior.tabsByWorktree[worktreeId] ?? []).map((current) => {
    const candidate = incomingTabsById.get(current.id)
    return candidate ? { ...candidate, ptyId: current.ptyId } : current
  })
  const terminalTabIds = new Set(tabs.map((tab) => tab.id))
  const unifiedTabs = rebaseUnifiedTabs(
    incoming.unifiedTabs?.[worktreeId] ?? [],
    prior.unifiedTabs?.[worktreeId] ?? [],
    terminalTabIds
  )
  // Why: writing empty rows for a workspace the window dropped kept removed workspaces on disk forever.
  if (
    tabs.length === 0 &&
    unifiedTabs.length === 0 &&
    !Object.hasOwn(incoming.tabsByWorktree, worktreeId)
  ) {
    // Rebasing left nothing valid, so any incoming record here is rejected too.
    return {}
  }

  const validTabIds = new Set([...terminalTabIds, ...unifiedTabs.map((tab) => tab.id)])
  const groups = rebaseTabGroups(
    incoming.tabGroups?.[worktreeId] ?? prior.tabGroups?.[worktreeId] ?? [],
    validTabIds
  )
  const groupLayout = pruneTabGroupLayoutAfterRetirement(
    incoming.tabGroupLayouts?.[worktreeId] ?? prior.tabGroupLayouts?.[worktreeId],
    new Set(groups.map((group) => group.id))
  )
  const isValid = (tabId: string | null | undefined): boolean => validTabIds.has(tabId ?? '')
  const selected = incoming.activeTabIdByWorktree?.[worktreeId]
  const priorSelected = prior.activeTabIdByWorktree?.[worktreeId]
  const fallback = groups[0]?.activeTabId ?? tabs[0]?.id
  return {
    tabs,
    unifiedTabs: omitIfNewAndEmpty(unifiedTabs, incoming.unifiedTabs, worktreeId),
    groups: omitIfNewAndEmpty(groups, incoming.tabGroups, worktreeId),
    groupLayout,
    activeTabId: isValid(selected)
      ? selected
      : ((priorSelected && isValid(priorSelected) ? priorSelected : fallback) ?? null)
  }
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
  const revisions = mergeTopologyRevisions(
    incoming.terminalTopologyRevisionByRepoId,
    prior.terminalTopologyRevisionByRepoId
  )
  const withRevisions =
    revisions === incoming.terminalTopologyRevisionByRepoId
      ? incoming
      : { ...incoming, terminalTopologyRevisionByRepoId: revisions }
  if (
    incoming.tabsByWorktree === prior.tabsByWorktree &&
    incoming.terminalLayoutsByTabId === prior.terminalLayoutsByTabId &&
    incoming.unifiedTabs === prior.unifiedTabs &&
    incoming.tabGroups === prior.tabGroups &&
    incoming.tabGroupLayouts === prior.tabGroupLayouts &&
    incoming.activeTabIdByWorktree === prior.activeTabIdByWorktree &&
    incoming.terminalPtyIncarnationsByPaneKey === prior.terminalPtyIncarnationsByPaneKey
  ) {
    return withRevisions
  }

  const worktreeIds =
    incoming.tabsByWorktree === prior.tabsByWorktree
      ? Object.keys(prior.tabsByWorktree)
      : new Set([...Object.keys(prior.tabsByWorktree), ...Object.keys(incoming.tabsByWorktree)])
  const priorWins = (worktreeId: string): boolean => {
    const repoId = getRepoIdFromWorktreeId(worktreeId)
    if ((revisions?.[repoId] ?? 0) <= 0) {
      return false
    }
    const incomingRevision = incoming.terminalTopologyRevisionByRepoId?.[repoId] ?? 0
    const priorRevision = prior.terminalTopologyRevisionByRepoId?.[repoId] ?? 0
    return !(incomingRevision > priorRevision)
  }
  const rebasedIds = [...worktreeIds].filter(
    (worktreeId) => priorWins(worktreeId) && !worktreeMatchesPrior(worktreeId, incoming, prior)
  )
  if (rebasedIds.length === 0) {
    return withRevisions
  }

  let ownersByTabId: Map<string, Set<string>> | undefined
  const isOwnedElsewhere = (tabId: string, worktreeId: string): boolean => {
    ownersByTabId ??= collectAuthoritativeTerminalTabOwners(worktreeIds, incoming, prior, revisions)
    const owners = ownersByTabId.get(tabId)
    return owners !== undefined && (owners.size > 1 || !owners.has(worktreeId))
  }
  const tabsByWorktree = { ...incoming.tabsByWorktree }
  const terminalLayoutsByTabId = { ...incoming.terminalLayoutsByTabId }
  const unifiedTabs = { ...incoming.unifiedTabs }
  const tabGroups = { ...incoming.tabGroups }
  const tabGroupLayouts = { ...incoming.tabGroupLayouts }
  const activeTabIdByWorktree = { ...incoming.activeTabIdByWorktree }
  for (const worktreeId of rebasedIds) {
    rebaseWorkspaceLayouts(terminalLayoutsByTabId, worktreeId, incoming, prior, isOwnedElsewhere)
    const entries = rebaseWorkspaceEntries(worktreeId, incoming, prior)
    setOrDelete(tabsByWorktree, worktreeId, entries.tabs)
    setOrDelete(unifiedTabs, worktreeId, entries.unifiedTabs)
    setOrDelete(tabGroups, worktreeId, entries.groups)
    setOrDelete(tabGroupLayouts, worktreeId, entries.groupLayout)
    setOrDelete(activeTabIdByWorktree, worktreeId, entries.activeTabId)
  }

  const isPresent = (before: object | undefined, after: object): boolean =>
    before !== undefined || Object.keys(after).length > 0
  const next: WorkspaceSessionState = {
    ...withRevisions,
    tabsByWorktree,
    terminalLayoutsByTabId,
    activeTabIdByWorktree,
    ...(isPresent(incoming.unifiedTabs, unifiedTabs) ? { unifiedTabs } : {}),
    ...(isPresent(incoming.tabGroups, tabGroups) ? { tabGroups } : {}),
    ...(isPresent(incoming.tabGroupLayouts, tabGroupLayouts) ? { tabGroupLayouts } : {})
  }
  const incarnations = rebaseIncarnationBindings(next, prior)
  const rebasedSession =
    incarnations === next.terminalPtyIncarnationsByPaneKey
      ? next
      : { ...next, terminalPtyIncarnationsByPaneKey: incarnations }
  if (rewrites) {
    const rebasedWorktrees = rebasedIds.map((worktreeId) => ({
      worktreeId,
      tabIds: [
        ...(prior.tabsByWorktree[worktreeId] ?? []),
        ...(incoming.tabsByWorktree[worktreeId] ?? [])
      ].map((tab) => tab.id)
    }))
    collectMembershipRewrites(incoming, rebasedSession, rebasedWorktrees, rewrites)
  }
  return rebasedSession
}
