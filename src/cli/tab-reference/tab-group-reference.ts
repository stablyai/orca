import type {
  RuntimeMobileSessionTabGroup,
  RuntimeMobileSessionTabsResult
} from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { chatSessionForTabId, copiedTabValue } from './copied-tab-reference'

export type TabInGroup = {
  snapshot: RuntimeMobileSessionTabsResult
  tabId: string
  group: RuntimeMobileSessionTabGroup
}

function groupTabIds(
  snapshot: RuntimeMobileSessionTabsResult,
  value: string,
  chatSession: string | null
): string[] {
  const aliases = snapshot.tabs.flatMap((tab) => {
    if (tab.type === 'terminal') {
      return tab.terminal === value ? [tab.parentTabId] : []
    }
    if (tab.type === 'agent-session') {
      return chatSession && tab.sessionId === chatSession ? [tab.id] : []
    }
    return tab.type === 'browser' && tab.browserPageId === value ? [tab.id] : []
  })
  return [value, ...aliases]
}

function lookUpTab(
  inventory: readonly RuntimeMobileSessionTabsResult[],
  value: string,
  chatSession: string | null
): TabInGroup | null {
  for (const snapshot of inventory) {
    for (const tabId of groupTabIds(snapshot, value, chatSession)) {
      const group = snapshot.tabGroups?.find((candidate) => candidate.tabOrder.includes(tabId))
      if (group) {
        return { snapshot, tabId, group }
      }
    }
  }
  return null
}

/** The inventory names only a browser tab's active page, so the page list places the others. */
async function lookUpPage(
  client: RuntimeClient,
  inventory: readonly RuntimeMobileSessionTabsResult[],
  pageId: string
): Promise<TabInGroup | null> {
  // The id may not be a page at all, so a browser error would mislead: report the tab as not found.
  const listed = await client.call('browser.tabList', {}).catch(() => null)
  const browserWorkspaceId = listed?.result.tabs.find(
    (page) => page.browserPageId === pageId
  )?.browserWorkspaceId
  if (!browserWorkspaceId) {
    return null
  }
  const row = inventory
    .flatMap((snapshot) => snapshot.tabs)
    .find((tab) => tab.type === 'browser' && tab.browserWorkspaceId === browserWorkspaceId)
  return row ? lookUpTab(inventory, row.id, null) : null
}

export async function findTab(
  client: RuntimeClient,
  inventory: readonly RuntimeMobileSessionTabsResult[],
  reference: string
): Promise<TabInGroup> {
  const value = copiedTabValue(reference)
  const found =
    lookUpTab(inventory, value, chatSessionForTabId(reference)) ??
    (await lookUpPage(client, inventory, value))
  if (found) {
    return found
  }
  throw new RuntimeClientError(
    'tab_not_found',
    `Tab not found: ${value}. Take its id from \`orca terminal list\`, or from the tab's menu (Copy Tab ID). A chat needs the whole Copy Tab ID block.`
  )
}
