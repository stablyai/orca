import { projectLayoutLeaves, findNeighbor } from './links/placement/adjacent-link-open-group'
import type {
  Tab,
  TabGroup,
  TabGroupLayoutNode
} from '../../../shared/workspace-layout/tab-groups/tab-types'
import type {
  WorkerTabPlacement,
  WorkerTabSurface
} from '../../../shared/orchestration/workers/worker-tab-placement'
import type { TerminalLayoutSnapshot } from '../../../shared/workspace-layout/terminal-tab-types'
import { collectLeafIds } from '../../../shared/workspace-layout/terminal-topology/terminal-pane-layout-tree'
import type { TabSplitTarget } from '../store/slices/tabs/tabs-slice-contract'

type PlacementTab = Pick<Tab, 'id' | 'entityId' | 'executionHostId' | 'contentType' | 'groupId'>

export function resolveWorkerTabPlacement(
  hint: WorkerTabPlacement,
  layout: TabGroupLayoutNode | undefined,
  groups: readonly Pick<TabGroup, 'id' | 'tabOrder'>[],
  tabs: readonly PlacementTab[],
  terminals: Readonly<Record<string, TerminalLayoutSnapshot>>
): { targetGroupId: string } | { split: TabSplitTarget } | null {
  if (!layout) {
    return null
  }
  const leaves = projectLayoutLeaves(layout)
  const groupByTab = new Map(
    groups.flatMap((group) => group.tabOrder.map((id) => [id, group.id] as const))
  )
  const live = new Set(leaves.map((leaf) => leaf.groupId))
  const chatGroups = new Map<string, string>()
  const terminalGroups = new Map<string, string>()
  for (const tab of tabs) {
    if (
      (tab.executionHostId && tab.executionHostId !== 'local') ||
      groupByTab.get(tab.id) !== tab.groupId ||
      !live.has(tab.groupId)
    ) {
      continue
    }
    if (tab.contentType === 'agent-session') {
      chatGroups.set(tab.entityId, tab.groupId)
    }
    if (tab.contentType === 'terminal') {
      for (const leaf of collectLeafIds(terminals[tab.entityId]?.root)) {
        terminalGroups.set(leaf, tab.groupId)
      }
    }
  }
  const groupOf = (surface: WorkerTabSurface) =>
    'sessionId' in surface
      ? chatGroups.get(surface.sessionId)
      : terminalGroups.get(surface.terminalLeafId)
  const source = leaves.find((leaf) => leaf.groupId === groupOf(hint.creator))
  if (!source) {
    return null
  }
  for (const worker of hint.siblings) {
    const group = groupOf(worker)
    if (group && group !== source.groupId) {
      return { targetGroupId: group }
    }
  }
  const right = leaves.find(
    (leaf) =>
      findNeighbor(source.rect, leaf.rect)?.side === 'right' &&
      groups.some((group) => group.id === leaf.groupId)
  )
  return right
    ? { targetGroupId: right.groupId }
    : { split: { sourceGroupId: source.groupId, splitDirection: 'right', activate: false } }
}
