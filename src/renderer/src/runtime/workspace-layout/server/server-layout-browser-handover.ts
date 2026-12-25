// A desktop's own browser tabs in a server workspace (pages in this desktop's webview) are written to the server before frames draw it.

import type { AppState } from '@/store/types'
import { DESKTOP_TAB_KEPT_AT } from '../../../../../shared/browser/client-hosting/browser-tab-client-host'
import type { PublishedWorkspaceLayout } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { WindowLayoutCommand } from '../commands/layout-apply-send'
import { areDesktopPages } from './desktop-own-browser-tab'

/** One desktop tab handed to the server: the commands that write it, and the ids that show it here. */
export type DesktopTabHandover = {
  tabId: string
  entityId: string
  /** Sent in order, each once the one before was applied. */
  commands: WindowLayoutCommand[]
  /** A browser tab or editor view without a session row must close through the server layout. */
  closesByLayout: boolean
}

/**
 * This desktop's own browser tabs, in tab order: ones the server lists nowhere, and ones it lists as
 * this desktop's, which a repeat open marks as still hosted. A page of a server's is not one.
 */
export function desktopOnlyBrowserHandovers(
  state: AppState,
  key: string,
  layout: PublishedWorkspaceLayout | undefined,
  ownHostClientId: string | null,
  ownPairedDeviceId?: string | null
): DesktopTabHandover[] {
  if (!ownHostClientId) {
    return []
  }
  const listed = new Map(layout?.tabs.map((tab) => [tab.id, tab]))
  const records = new Map(layout?.browserTabs.map((tab) => [tab.id, tab]))
  const tabs = new Map((state.unifiedTabsByWorktree[key] ?? []).map((tab) => [tab.id, tab]))
  const order = new Set((state.groupsByWorktree[key] ?? []).flatMap((group) => group.tabOrder))
  return [...order].flatMap((tabId) => {
    const tab = tabs.get(tabId)
    const browserTab = (state.browserTabsByWorktree[key] ?? []).find(
      (entry) => entry.id === tab?.entityId
    )
    const pages = browserTab ? (state.browserPagesByWorkspace[browserTab.id] ?? []) : []
    const local = areDesktopPages(state, pages)
    const record = records.get(browserTab?.id ?? '')
    const ours =
      record?.clientHost?.desktopOnly === true &&
      record.clientHost.browserHostClientId === ownHostClientId
    if (!tab || !browserTab || !local || (listed.has(tab.id) && !ours)) {
      return []
    }
    const [first, ...rest] = pages
    if (!first) {
      return []
    }
    const kept =
      listed.get(tab.id)?.entityId === browserTab.id &&
      ours &&
      record?.pageIds?.includes(first.id) === true &&
      Boolean(ownPairedDeviceId) &&
      record.clientHost?.pairedDeviceId === ownPairedDeviceId &&
      record.clientHost?.savedAt === DESKTOP_TAB_KEPT_AT
    // A tab the server holds keeps its pages; one added since it was handed over goes too.
    const commands: WindowLayoutCommand[] = rest
      .filter((page) => !record?.pageIds?.includes(page.id))
      .map((page): WindowLayoutCommand => ({
        type: 'openBrowserPage',
        browserTabId: browserTab.id,
        pageId: page.id
      }))
    if (!kept) {
      commands.unshift({
        type: 'openBrowserTab',
        tabId: tab.id,
        browserTabId: browserTab.id,
        pageId: first.id,
        profileId: browserTab.sessionProfileId ?? null,
        sessionPartition: browserTab.sessionPartition ?? null,
        // A group only this desktop drew is not the server's: its main then places the tab itself.
        ...(layout?.groups.some((group) => group.id === tab.groupId)
          ? { groupId: tab.groupId }
          : {}),
        createdAt: tab.createdAt,
        browserCreatedAt: browserTab.createdAt,
        clientHost: {
          browserHostClientId: ownHostClientId,
          desktopOnly: true,
          savedAt: Date.now()
        }
      })
    }
    return [{ tabId: tab.id, entityId: browserTab.id, commands, closesByLayout: true }]
  })
}
