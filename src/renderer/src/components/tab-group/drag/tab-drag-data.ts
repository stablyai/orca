import type { TabGroup } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type { TabSplitDirection } from '../../../store/slices/tabs/tabs-slice-contract'
import type { TabLeadingIconSpec } from '../../tab-bar/strip/TabLeadingIcon'
import type { TabStripOrientation } from '../../tab-bar/strip/tab-strip-orientation'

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
  /** Shared leading icon spec from the tab itself so the drag preview matches its resting icon and status. */
  leadingIcon?: TabLeadingIconSpec
  /** A bot's Home: first in its group, so it does not drag and nothing drops before it. */
  fixedFirst?: true
  /** Which axis splits this tab into before/after halves when another tab hovers it. */
  stripOrientation?: TabStripOrientation
}

export type TabPaneDropData = {
  kind: 'pane-body'
  worktreeId: string
  groupId: string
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
