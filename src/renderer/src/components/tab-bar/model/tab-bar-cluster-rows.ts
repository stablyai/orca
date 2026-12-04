import type { TabCluster } from '../../../../../shared/workspace-layout/tab-groups/tab-cluster'
import { tabClusterRuns } from '../../../../../shared/workspace-layout/tab-groups/tab-cluster-runs'
import type { TabBarItem } from './tab-bar-item-model'

export type TabClusterHead = {
  cluster: TabCluster
  memberIds: string[]
  collapsed: boolean
  /** All members are hidden: the anchor row draws only the chip. */
  anchorOnly: boolean
}

export type TabBarClusterRows = {
  items: TabBarItem[]
  headByAnchorTabId: Map<string, TabClusterHead>
}

/** Collapsed members disappear except their chip anchor; an active member keeps its group expanded on screen. */
export function buildTabBarClusterRows(
  items: readonly TabBarItem[],
  activeVisibleTabId: string | null
): TabBarClusterRows {
  const runs = tabClusterRuns(
    items.map((item) => item.id),
    items
  )
  if (runs.length === 0) {
    return { items: [...items], headByAnchorTabId: new Map() }
  }
  const headByAnchorTabId = new Map<string, TabClusterHead>()
  const hidden = new Set<string>()
  for (const run of runs) {
    const collapsed = run.cluster.collapsed === true
    const activeInside = activeVisibleTabId !== null && run.tabIds.includes(activeVisibleTabId)
    const anchorOnly = collapsed && !activeInside
    if (anchorOnly) {
      for (const tabId of run.tabIds.slice(1)) {
        hidden.add(tabId)
      }
    }
    headByAnchorTabId.set(run.tabIds[0]!, {
      cluster: run.cluster,
      memberIds: run.tabIds,
      collapsed,
      anchorOnly
    })
  }
  return {
    items: hidden.size === 0 ? [...items] : items.filter((item) => !hidden.has(item.id)),
    headByAnchorTabId
  }
}
