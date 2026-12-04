import type { RuntimeMobileSessionSnapshotTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import type { TabCluster } from '../../../../shared/workspace-layout/tab-groups/tab-cluster'
import type { TerminalTab } from '../../../../shared/workspace-layout/terminal-tab-types'

export type HeadlessSessionTabProps = {
  title?: string
  customTitle?: string | null
  color?: string | null
  isPinned?: boolean
  viewMode?: 'terminal' | 'chat'
  cluster?: TabCluster | null
}

export function withTerminalRowProps(
  tabs: readonly TerminalTab[],
  tabId: string,
  props: HeadlessSessionTabProps
): TerminalTab[] | null {
  if (!tabs.some((tab) => tab.id === tabId)) {
    return null
  }
  return tabs.map((tab) =>
    tab.id === tabId
      ? {
          ...tab,
          ...(props.color !== undefined ? { color: props.color } : {}),
          ...(props.isPinned !== undefined ? { isPinned: props.isPinned } : {}),
          ...(props.viewMode !== undefined ? { viewMode: props.viewMode } : {})
        }
      : tab
  )
}

export function withUnifiedTabProps(
  tabs: readonly Tab[],
  unifiedId: string,
  props: HeadlessSessionTabProps
): Tab[] | null {
  if (!tabs.some((tab) => tab.id === unifiedId || tab.entityId === unifiedId)) {
    return null
  }
  return tabs.map((tab) => {
    if (tab.id !== unifiedId && tab.entityId !== unifiedId) {
      return tab
    }
    const next = {
      ...tab,
      ...(props.color !== undefined ? { color: props.color } : {}),
      ...(props.isPinned !== undefined ? { isPinned: props.isPinned } : {}),
      ...(props.cluster ? { cluster: props.cluster } : {})
    }
    // Pinned tabs never belong to a cluster; null leaves the group.
    if (props.isPinned === true || next.isPinned === true || props.cluster === null) {
      delete next.cluster
    }
    return next
  })
}

export function withSnapshotTabProps(
  tabs: readonly RuntimeMobileSessionSnapshotTab[],
  tabId: string,
  topLevelTabId: (tab: RuntimeMobileSessionSnapshotTab) => string,
  props: HeadlessSessionTabProps
): { tabs: RuntimeMobileSessionSnapshotTab[]; changed: boolean } {
  let changed = false
  const nextTabs = tabs.map((tab) => {
    if (topLevelTabId(tab) !== tabId) {
      return tab
    }
    changed = true
    const next = {
      ...tab,
      ...(props.title !== undefined ? { title: props.title } : {}),
      ...(props.customTitle !== undefined && tab.type === 'terminal'
        ? { customTitle: props.customTitle }
        : {}),
      ...(props.color !== undefined ? { color: props.color } : {}),
      ...(props.isPinned !== undefined ? { isPinned: props.isPinned } : {}),
      ...(props.viewMode !== undefined ? { viewMode: props.viewMode } : {}),
      ...(props.cluster ? { cluster: props.cluster } : {})
    }
    if (props.isPinned === true || next.isPinned === true || props.cluster === null) {
      delete next.cluster
    }
    return next
  })
  return { tabs: nextTabs, changed }
}
