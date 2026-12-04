import type { TabCluster } from '../../../../../shared/workspace-layout/tab-groups/tab-cluster'

/** Group commands the window sends through the layout owner. */
export type WindowTabClusterCommand =
  | { type: 'setTabCluster'; tabId: string; cluster: TabCluster | null }
  | {
      type: 'updateTabCluster'
      tabId: string
      groupId: string
      clusterId: string
      name?: string
      color?: string
      collapsed?: boolean
    }
  | { type: 'moveTabCluster'; tabId: string; groupId: string; clusterId: string; index: number }
