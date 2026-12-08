// Per-worktree editor/tab-bar selection map cleanup during worktree layout removal.

import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import { recordDraft } from '../../record-transitions/keyed-record-transitions'
import type { GroupLayoutDrafts } from './collapse-emptied-kept-groups'
import type {
  Tab,
  WorkspaceVisibleTabType
} from '../../../../../shared/workspace-layout/tab-groups/tab-types'

function finishSelectionRecord<T>(
  draft: ReturnType<typeof recordDraft<T>>,
  source: Record<string, T> | undefined
): Record<string, T> {
  const out = draft.finish()
  return !ORCA_LAYOUT_OWNER_IS_MAIN && out === source ? { ...out } : out
}

export function buildRemovedWorktreeSelectionRecords(args: {
  worktreeIds: ReadonlySet<string>
  survivingIds: ReadonlySet<string>
  removedContentIds: ReadonlySet<string>
  removedPlacementIds: ReadonlySet<string>
  movedTabs: readonly Tab[]
  affectedWorkspaces: Set<string>
  drafts: GroupLayoutDrafts
  currentActiveFiles: Record<string, string | null> | undefined
  keptActiveFileIds: Record<string, string | null> | undefined
  currentTabBarOrders: Record<string, string[]> | undefined
  keptTabBarOrder: Record<string, string[]> | undefined
  currentActiveTypes: Record<string, WorkspaceVisibleTabType> | undefined
}): {
  activeFileIds: Record<string, string | null>
  tabBarOrders: Record<string, string[]>
  activeTypes: Record<string, WorkspaceVisibleTabType>
} {
  const {
    worktreeIds,
    survivingIds,
    removedContentIds,
    removedPlacementIds,
    movedTabs,
    affectedWorkspaces,
    drafts
  } = args
  const activeFilesDraft = recordDraft(args.keptActiveFileIds ?? args.currentActiveFiles ?? {})
  if (!args.keptActiveFileIds) {
    for (const worktreeId of worktreeIds) {
      activeFilesDraft.delete(worktreeId)
    }
  }
  for (const [id, selected] of Object.entries(activeFilesDraft.view())) {
    if (selected && !survivingIds.has(selected)) {
      activeFilesDraft.set(id, null)
    }
  }
  const ownerOrdersDraft = recordDraft(args.keptTabBarOrder ?? args.currentTabBarOrders ?? {})
  if (!args.keptTabBarOrder) {
    for (const worktreeId of worktreeIds) {
      ownerOrdersDraft.delete(worktreeId)
    }
  }
  const ownerActiveTypesDraft = recordDraft(args.currentActiveTypes ?? {})
  for (const worktreeId of worktreeIds) {
    ownerActiveTypesDraft.delete(worktreeId)
  }
  for (const tab of movedTabs) {
    affectedWorkspaces.add(tab.worktreeId)
    if (drafts.layout.get(tab.worktreeId) == null) {
      drafts.layout.set(tab.worktreeId, { type: 'leaf', groupId: tab.groupId })
    }
    if (drafts.activeGroups.get(tab.worktreeId) == null) {
      drafts.activeGroups.set(tab.worktreeId, tab.groupId)
    }
    ownerOrdersDraft.set(tab.worktreeId, [
      ...(ownerOrdersDraft.get(tab.worktreeId) ?? []),
      tab.entityId
    ])
    if (activeFilesDraft.get(tab.worktreeId) == null) {
      activeFilesDraft.set(tab.worktreeId, tab.entityId)
    }
    if (ownerActiveTypesDraft.get(tab.worktreeId) == null) {
      ownerActiveTypesDraft.set(tab.worktreeId, 'editor')
    }
  }
  if (removedContentIds.size > 0 || removedPlacementIds.size > 0) {
    for (const [id, order] of Object.entries(ownerOrdersDraft.view())) {
      const filtered = order.filter(
        (item) => !removedContentIds.has(item) && !removedPlacementIds.has(item)
      )
      if (filtered.length !== order.length) {
        ownerOrdersDraft.set(id, filtered)
      }
    }
  }
  const tabBarOrders = ORCA_LAYOUT_OWNER_IS_MAIN
    ? ownerOrdersDraft.finish()
    : Object.fromEntries(
        Object.entries(ownerOrdersDraft.finish()).map(([id, order]) => [
          id,
          order.filter((item) => !removedContentIds.has(item) && !removedPlacementIds.has(item))
        ])
      )
  return {
    activeFileIds: finishSelectionRecord(activeFilesDraft, args.currentActiveFiles),
    tabBarOrders,
    activeTypes: finishSelectionRecord(ownerActiveTypesDraft, args.currentActiveTypes)
  }
}
