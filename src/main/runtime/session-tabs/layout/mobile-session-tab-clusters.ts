import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { TabCluster } from '../../../../shared/workspace-layout/tab-groups/tab-cluster'
import { normalizeTabClusterRuns } from '../../../../shared/workspace-layout/tab-groups/tab-cluster-runs'

type MobileSessionSnapshotTab = RuntimeMobileSessionTabsSnapshot['tabs'][number]

export function mobileSessionTopLevelTabId(tab: MobileSessionSnapshotTab): string {
  return tab.type === 'terminal' ? tab.parentTabId : tab.id
}

/** Apply membership for a flat client order to every surface of each top-level tab. */
export function normalizeSnapshotTabClusters(
  snapshot: RuntimeMobileSessionTabsSnapshot,
  order: readonly string[],
  movedTabId?: string
): { tabs: RuntimeMobileSessionTabsSnapshot['tabs']; clusterByTabId: Map<string, TabCluster> } {
  const rows: { id: string; isPinned?: boolean; cluster?: TabCluster }[] = []
  const seen = new Set<string>()
  for (const tab of snapshot.tabs) {
    const id = mobileSessionTopLevelTabId(tab)
    if (seen.has(id)) {
      continue
    }
    seen.add(id)
    rows.push({
      id,
      ...(tab.isPinned !== undefined ? { isPinned: tab.isPinned } : {}),
      ...(tab.cluster ? { cluster: tab.cluster } : {})
    })
  }
  const normalized = normalizeTabClusterRuns(order, rows, movedTabId)
  const clusterByTabId = new Map<string, TabCluster>()
  for (const row of normalized.tabs) {
    if (row.cluster) {
      clusterByTabId.set(row.id, row.cluster)
    }
  }
  const tabs = snapshot.tabs.map((tab) => {
    const id = mobileSessionTopLevelTabId(tab)
    const cluster = clusterByTabId.get(id)
    if (cluster) {
      return { ...tab, cluster }
    }
    if (tab.cluster === undefined) {
      return tab
    }
    const next = { ...tab }
    delete next.cluster
    return next
  })
  return { tabs, clusterByTabId }
}

/** Drop a tab's membership on a cross-pane move; its old group keeps the remaining contiguous run. */
export function clearSnapshotTabCluster(
  snapshot: RuntimeMobileSessionTabsSnapshot,
  tabId: string
): {
  tabs: RuntimeMobileSessionTabsSnapshot['tabs']
  clusterByTabId: Map<string, TabCluster>
} {
  const clusterByTabId = new Map<string, TabCluster>()
  for (const tab of snapshot.tabs) {
    const id = mobileSessionTopLevelTabId(tab)
    if (id !== tabId && tab.cluster) {
      clusterByTabId.set(id, tab.cluster)
    }
  }
  return {
    clusterByTabId,
    tabs: snapshot.tabs.map((tab) => {
      if (mobileSessionTopLevelTabId(tab) !== tabId || tab.cluster === undefined) {
        return tab
      }
      const next = { ...tab }
      delete next.cluster
      return next
    })
  }
}
