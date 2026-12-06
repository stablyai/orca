import type { RuntimeMobileSessionSnapshotTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { RuntimeMobileSessionTabGroup } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { insertTabIdIntoOrder } from '../../../../shared/workspace-layout/tab-groups/tab-order'

export function placeTabAfterDesktopTab(
  tabGroups: RuntimeMobileSessionTabGroup[],
  tabs: readonly RuntimeMobileSessionSnapshotTab[],
  parentTabId: string,
  isPinned: boolean,
  afterDesktopTabId: string
): void {
  const group = tabGroups.find((candidate) => candidate.tabOrder.includes(parentTabId))
  if (!group?.tabOrder.includes(afterDesktopTabId)) {
    return
  }
  const topLevelTabs = tabs.map((candidate) => ({
    id: candidate.type === 'terminal' ? candidate.parentTabId : candidate.id,
    isPinned: candidate.isPinned === true
  }))
  group.tabOrder = insertTabIdIntoOrder(
    group.tabOrder,
    topLevelTabs,
    parentTabId,
    isPinned,
    afterDesktopTabId
  )
}
