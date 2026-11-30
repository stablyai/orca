// A teammate's watched frame as this window draws it: under their own workspace key, and each page
// they opened listed as a row placed on their computer, as the host window lists the owner's.
import type { RuntimeMobileSessionTabsResult } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeMobileSessionBrowserTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { ClientHostedBrowserRow } from '../../../../shared/browser/client-hosting/client-hosted-browser-rows'
import type { PersonWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'
import { withoutSessionTabs } from '../../../../shared/remote-runtime/session-graph/session-tabs-without'

export type ViewedFrame = {
  frame: RuntimeMobileSessionTabsResult
  pageRows: ClientHostedBrowserRow[]
  /** Each row's page by its tab in their list, which a close names. */
  pageTabIds: Map<string, string>
  /** Each ready terminal's host handle by its local PTY id, for host RPCs like terminal.split. */
  terminalHandlesByPtyId: Map<string, string>
}

export function toViewedFrame(
  frame: RuntimeMobileSessionTabsResult,
  key: PersonWorkspaceKey
): ViewedFrame {
  const pages = frame.tabs.filter(
    (tab): tab is RuntimeMobileSessionBrowserTab => tab.type === 'browser'
  )
  const terminalHandlesByPtyId = new Map<string, string>()
  for (const tab of frame.tabs) {
    if (tab.type === 'terminal' && tab.status === 'ready' && tab.ptyId && tab.terminal) {
      terminalHandlesByPtyId.set(tab.ptyId, tab.terminal)
    }
  }
  // This window reaches their terminals on this host by PTY, not by a client's handle.
  const keyed = {
    ...frame,
    worktree: key,
    tabs: frame.tabs.map((tab) =>
      tab.type === 'terminal' && tab.status === 'ready' && tab.ptyId
        ? { ...tab, terminal: tab.ptyId }
        : tab
    )
  }
  return {
    frame:
      pages.length === 0 ? keyed : withoutSessionTabs(keyed, new Set(pages.map(({ id }) => id))),
    pageTabIds: new Map(
      pages.flatMap((page) => (page.browserPageId ? [[page.browserPageId, page.id] as const] : []))
    ),
    terminalHandlesByPtyId,
    pageRows: pages.flatMap((page) =>
      page.browserPageId
        ? [
            {
              browserPageId: page.browserPageId,
              worktreeId: key,
              url: page.url,
              title: page.title,
              loading: page.loading,
              browserHostClientId:
                page.placement?.kind === 'client' ? page.placement.browserHostClientId : '',
              hostDeviceName: page.clientHost?.deviceName ?? null,
              hostAbsent: page.clientHost?.offline === true
            }
          ]
        : []
    )
  }
}
