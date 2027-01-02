import { omitStoredFields } from '#shared/workspace-layout/persistence/stored-record-fields'
import type { Tab, TabGroup } from '#shared/workspace-layout/tab-groups/tab-types'
import { workspaceRootGroupId } from '#shared/workspace-layout/persistence/workspace-layout-minted-ids'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import {
  replaceRecordEntries,
  replaceTabBuckets
} from '../../record-transitions/keyed-record-transitions'
import { ownWorkspaceEntries } from '@/lib/workspace/ownership/own-workspace-entries'

export function findTabAndWorktree(
  tabsByWorktree: Record<string, Tab[]>,
  tabId: string
): { tab: Tab; worktreeId: string } | null {
  for (const [worktreeId, tabs] of Object.entries(tabsByWorktree)) {
    const tab = tabs.find((t) => t.id === tabId)
    if (tab) {
      return { tab, worktreeId }
    }
  }
  return null
}

export function findGroupForTab(
  groupsByWorktree: Record<string, TabGroup[]>,
  worktreeId: string,
  groupId: string
): TabGroup | null {
  const groups = groupsByWorktree[worktreeId] ?? []
  return groups.find((g) => g.id === groupId) ?? null
}

export function findGroupAndWorktree(
  groupsByWorktree: Record<string, TabGroup[]>,
  groupId: string
): { group: TabGroup; worktreeId: string } | null {
  for (const [worktreeId, groups] of Object.entries(groupsByWorktree)) {
    const group = groups.find((candidate) => candidate.id === groupId)
    if (group) {
      return { group, worktreeId }
    }
  }
  return null
}

/** The workspace a "+" action belongs to: the invoking group's owner, else the active one.
 *  An empty floating panel has no group, so it passes the floating workspace ID instead. */
export function resolveCreationTarget(
  state: { groupsByWorktree: Record<string, TabGroup[]>; activeWorktreeId: string | null },
  groupId: string | undefined
): { worktreeId: string | null; groupId: string | undefined } {
  if (groupId === FLOATING_TERMINAL_WORKTREE_ID) {
    return { worktreeId: FLOATING_TERMINAL_WORKTREE_ID, groupId: undefined }
  }
  const holdsGroup = (worktreeId: string | null): worktreeId is string =>
    worktreeId !== null &&
    (state.groupsByWorktree[worktreeId] ?? []).some((group) => group.id === groupId)
  // The active and floating workspaces own nearly every "+"; only another group pays for the full search.
  const worktreeId =
    !groupId || holdsGroup(state.activeWorktreeId)
      ? state.activeWorktreeId
      : holdsGroup(FLOATING_TERMINAL_WORKTREE_ID)
        ? FLOATING_TERMINAL_WORKTREE_ID
        : (findGroupAndWorktree(state.groupsByWorktree, groupId)?.worktreeId ??
          state.activeWorktreeId)
  return { worktreeId, groupId }
}

export function findTabByEntityInGroup(
  tabsByWorktree: Record<string, Tab[]>,
  worktreeId: string,
  groupId: string,
  entityId: string,
  contentType?: Tab['contentType']
): Tab | null {
  const tabs = tabsByWorktree[worktreeId] ?? []
  return (
    tabs.find(
      (tab) =>
        tab.groupId === groupId &&
        tab.entityId === entityId &&
        (contentType ? tab.contentType === contentType : true)
    ) ?? null
  )
}

export function ensureGroup(
  groupsByWorktree: Record<string, TabGroup[]>,
  activeGroupIdByWorktree: Record<string, string>,
  worktreeId: string,
  preferredGroupId?: string
): {
  group: TabGroup
  groupsByWorktree: Record<string, TabGroup[]>
  activeGroupIdByWorktree: Record<string, string>
} {
  const { group, created } = ensureWorktreeGroup(
    groupsByWorktree[worktreeId],
    worktreeId,
    preferredGroupId
  )
  if (!created) {
    return { group, groupsByWorktree, activeGroupIdByWorktree }
  }
  return {
    group,
    groupsByWorktree: replaceRecordEntries(groupsByWorktree, [[worktreeId, [group]]]),
    activeGroupIdByWorktree: replaceRecordEntries(activeGroupIdByWorktree, [[worktreeId, group.id]])
  }
}

/** ensureGroup for one worktree's groups; a created group becomes the worktree's only and active group. */
export function ensureWorktreeGroup(
  groups: TabGroup[] | undefined,
  worktreeId: string,
  preferredGroupId?: string
): { group: TabGroup; created: boolean } {
  const existing = groups?.find((group) => group.id === preferredGroupId) ?? groups?.[0]
  if (existing) {
    return { group: existing, created: false }
  }
  // The root group id main and the Loader mint for a workspace with no group.
  const groupId = workspaceRootGroupId(worktreeId)
  return { group: { id: groupId, worktreeId, activeTabId: null, tabOrder: [] }, created: true }
}

/** The empty root group this window made for an empty workspace; no host ever lists it. */
export function isLoneEmptyRootGroup(groups: readonly TabGroup[], worktreeId: string): boolean {
  return (
    groups.length === 1 &&
    groups[0]!.tabOrder.length === 0 &&
    groups[0]!.id === workspaceRootGroupId(worktreeId)
  )
}

export function updateGroup(groups: TabGroup[], updated: TabGroup): TabGroup[] {
  return groups.map((g) => (g.id === updated.id ? updated : g))
}

function commitUnifiedTabBuckets(
  tabsByWorktree: Record<string, Tab[]>,
  replacements: Iterable<readonly [workspaceId: string, tabs: Tab[]]>
): { unifiedTabsByWorktree: Record<string, Tab[]> } {
  return {
    unifiedTabsByWorktree: replaceTabBuckets(tabsByWorktree, replacements)
  }
}

/** Patch one tab; return null if absent so callers can return {} to Zustand. */
export function patchTab(
  tabsByWorktree: Record<string, Tab[]>,
  tabId: string,
  patch: Partial<Tab>
): { unifiedTabsByWorktree: Record<string, Tab[]> } | null {
  const found = findTabAndWorktree(tabsByWorktree, tabId)
  if (!found) {
    return null
  }
  const patchChangesTab = (Object.keys(patch) as (keyof Tab)[]).some(
    (key) => found.tab[key] !== patch[key]
  )
  if (!patchChangesTab) {
    return null
  }
  const { worktreeId } = found
  const tabs = tabsByWorktree[worktreeId] ?? []
  return commitUnifiedTabBuckets(tabsByWorktree, [
    [worktreeId, tabs.map((t) => (t.id === tabId ? { ...t, ...patch } : t))]
  ])
}

/** The mark is this window's own note about a tab, no part of the layout its owner keeps. */
export function withoutServerMark(
  tabsByWorktree: Record<string, Tab[]>,
  worktreeId: string,
  tabId: string
): { unifiedTabsByWorktree: Record<string, Tab[]> } {
  const tabs = tabsByWorktree[worktreeId] ?? []
  return commitUnifiedTabBuckets(tabsByWorktree, [
    [
      worktreeId,
      tabs.map((tab) => (tab.id === tabId ? omitStoredFields(tab, ['serverEntityId']) : tab))
    ]
  ])
}

export type TabLabelUpdate = {
  tabId: string
  label: string
  agentSessionAgent?: Tab['agentSessionAgent']
  /** Optional workspace hint to avoid scanning all worktrees. */
  worktreeId?: string
}

function applyLabelsToWorkspaceTabs(
  tabs: Tab[],
  updateByTabId: ReadonlyMap<string, TabLabelUpdate>,
  alreadyCloned: boolean,
  matchedTabIds: Set<string>
): Tab[] | null {
  let nextTabs: Tab[] | null = alreadyCloned ? tabs : null
  let changed = false
  for (let i = 0; i < tabs.length; i++) {
    const tab = tabs[i]
    const update = updateByTabId.get(tab.id)
    if (update === undefined) {
      continue
    }
    matchedTabIds.add(tab.id)
    const nextAgent = update.agentSessionAgent
    const agentChanged = nextAgent !== undefined && tab.agentSessionAgent !== nextAgent
    if (tab.label !== update.label || agentChanged) {
      nextTabs ??= tabs.slice()
      nextTabs[i] = {
        ...tab,
        label: update.label,
        ...(agentChanged ? { agentSessionAgent: nextAgent } : {})
      }
      changed = true
    }
  }
  return changed ? nextTabs : null
}

/** Patch labels across many tabs in one record update, cloning each touched workspace array once. */
export function patchTabLabels(
  tabsByWorktree: Record<string, Tab[]>,
  updates: readonly TabLabelUpdate[]
): { unifiedTabsByWorktree: Record<string, Tab[]> } | null {
  if (updates.length === 0) {
    return null
  }
  // Last update wins per tab, matching sequential setTabLabel calls.
  const finalByTabId = new Map<string, TabLabelUpdate>()
  for (const update of updates) {
    finalByTabId.set(update.tabId, update)
  }
  const hintedByWorktree = new Map<string, Map<string, TabLabelUpdate>>()
  const unresolved = new Map<string, TabLabelUpdate>()
  for (const update of finalByTabId.values()) {
    const { tabId, worktreeId } = update
    if (worktreeId !== undefined && Object.hasOwn(tabsByWorktree, worktreeId)) {
      let bucket = hintedByWorktree.get(worktreeId)
      if (!bucket) {
        bucket = new Map()
        hintedByWorktree.set(worktreeId, bucket)
      }
      bucket.set(tabId, update)
    } else {
      unresolved.set(tabId, update)
    }
  }
  const replacements = new Map<string, Tab[]>()
  for (const [worktreeId, updateByTabId] of hintedByWorktree) {
    const tabs = tabsByWorktree[worktreeId] ?? []
    const matchedTabIds = new Set<string>()
    const nextTabs = applyLabelsToWorkspaceTabs(tabs, updateByTabId, false, matchedTabIds)
    if (nextTabs) {
      replacements.set(worktreeId, nextTabs)
    }
    if (matchedTabIds.size < updateByTabId.size) {
      for (const [tabId, update] of updateByTabId) {
        if (!matchedTabIds.has(tabId)) {
          unresolved.set(tabId, update)
        }
      }
    }
  }
  if (unresolved.size > 0) {
    for (const [worktreeId, originalTabs] of ownWorkspaceEntries(tabsByWorktree)) {
      const existingReplacement = replacements.get(worktreeId)
      const baseTabs = existingReplacement ?? originalTabs
      const matchedTabIds = new Set<string>()
      const nextTabs = applyLabelsToWorkspaceTabs(
        baseTabs,
        unresolved,
        existingReplacement !== undefined,
        matchedTabIds
      )
      if (nextTabs) {
        replacements.set(worktreeId, nextTabs)
      }
      if (matchedTabIds.size > 0) {
        for (const tabId of matchedTabIds) {
          unresolved.delete(tabId)
        }
        if (unresolved.size === 0) {
          break
        }
      }
    }
  }
  if (replacements.size === 0) {
    return null
  }
  return commitUnifiedTabBuckets(tabsByWorktree, replacements)
}
