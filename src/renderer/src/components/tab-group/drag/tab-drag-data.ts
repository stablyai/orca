import type { TabCluster } from '../../../../../shared/workspace-layout/tab-groups/tab-cluster'
import type { TabGroup } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type { TabSplitDirection } from '../../../store/slices/tabs/tabs-slice-contract'

export type TabDropZone = 'center' | TabSplitDirection

export type TabDragItemData = {
  kind: 'tab'
  worktreeId: string
  groupId: string
  unifiedTabId: string
  visibleTabId: string
  tabType: 'terminal' | 'editor' | 'agent-session' | 'browser' | 'simulator' | 'room'
  label: string
  iconPath?: string
  color?: string | null
  agent?: TuiAgent | null
  /** A bot's Home: first in its group, so it does not drag and nothing drops before it. */
  fixedFirst?: true
}

export type TabPaneDropData = {
  kind: 'pane-body'
  worktreeId: string
  groupId: string
}

/** A collapsed or expanded chip: dropping on it joins the run after its last member. */
export type TabClusterDropData = {
  kind: 'tab-cluster'
  worktreeId: string
  groupId: string
  clusterId: string
  lastTabId: string | null
  cluster: TabCluster
}

export function canDropTabIntoPaneBody({
  activeDrag,
  groupsByWorktree,
  overGroupId,
  worktreeId
}: {
  activeDrag: TabDragItemData | null
  groupsByWorktree: Record<string, TabGroup[]>
  overGroupId: string
  worktreeId: string
}): boolean {
  if (!activeDrag || activeDrag.worktreeId !== worktreeId) {
    return false
  }

  const overGroup = (groupsByWorktree[worktreeId] ?? []).find((group) => group.id === overGroupId)
  if (!overGroup) {
    return false
  }

  return activeDrag.groupId !== overGroupId || overGroup.tabOrder.length > 1
}

export function isTabDragData(value: unknown): value is TabDragItemData {
  return Boolean(value) && typeof value === 'object' && (value as TabDragItemData).kind === 'tab'
}

export function isPaneDropData(value: unknown): value is TabPaneDropData {
  return (
    Boolean(value) && typeof value === 'object' && (value as TabPaneDropData).kind === 'pane-body'
  )
}

export function isTabClusterDropData(value: unknown): value is TabClusterDropData {
  return (
    Boolean(value) &&
    typeof value === 'object' &&
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: dnd-kit stores arbitrary drag data; the kind check is the discriminant.
    (value as TabClusterDropData).kind === 'tab-cluster'
  )
}
