import type {
  RuntimeMobileSessionTabGroup,
  RuntimeMobileSessionTabsResult
} from '../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { RuntimeClientError } from '../runtime/connection/types'
import { copiedTabValue } from './copied-tab-reference'

export type TabInGroup = {
  snapshot: RuntimeMobileSessionTabsResult
  tabId: string
  group: RuntimeMobileSessionTabGroup
}

function groupTabIds(snapshot: RuntimeMobileSessionTabsResult, value: string): string[] {
  const aliases = snapshot.tabs.flatMap((tab) => {
    if (tab.type === 'terminal') {
      return tab.terminal === value ? [tab.parentTabId] : []
    }
    return tab.type === 'browser' && tab.browserPageId === value ? [tab.id] : []
  })
  return [value, ...aliases]
}

export function findTabInGroups(
  inventory: readonly RuntimeMobileSessionTabsResult[],
  reference: string
): TabInGroup {
  const value = copiedTabValue(reference)
  for (const snapshot of inventory) {
    for (const tabId of groupTabIds(snapshot, value)) {
      const group = snapshot.tabGroups?.find((candidate) => candidate.tabOrder.includes(tabId))
      if (group) {
        return { snapshot, tabId, group }
      }
    }
  }
  throw new RuntimeClientError(
    'tab_not_found',
    `Tab not found: ${value}. Take its id from \`orca terminal list\`, or from the tab's menu (Copy Tab ID).`
  )
}
