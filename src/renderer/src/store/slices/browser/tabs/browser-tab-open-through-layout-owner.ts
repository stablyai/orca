// Propose browser tab/record/page IDs to main; select only after frame draws them with window page state. Record consumers wait through afterPendingTab.

import { readBrowserClientHostId } from '@/runtime/browser/client-hosting/browser-client-host-identity'
import type {
  BrowserPage,
  BrowserWorkspace
} from '../../../../../../shared/browser/workspaces/browser-workspace-types'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'
import { openContentTabThroughLayoutOwner } from '@/runtime/workspace-layout/intents/layout-owner-content-tab-open'
import { contentTabOpenPlacement } from '../../tabs/content-tab-open-placement'
import type { CreateBrowserTabOptions } from '../browser-slice-contract'
import type { AppStoreGet } from '../../../types'

type BrowserTabOpen = {
  worktreeId: string
  browserTab: BrowserWorkspace
  page: BrowserPage
  options: CreateBrowserTabOptions | undefined
  /** The window's own view of the tab, written once main's frame drew it. */
  showView: () => void
  /** Today's draw, for a twin main may route to a paired server. */
  drawHere: () => void
}

/** False when main is not asked (a paired server owns the workspace's layout): draw as today. */
export function openBrowserTabThroughLayoutOwner(get: AppStoreGet, open: BrowserTabOpen): boolean {
  const { worktreeId, browserTab, page, options } = open
  const state = get()
  // A tab named by its page is named so in main too, as a frame-drawn server writes it.
  const tabId = options?.namedByPage ? browserTab.id : createBrowserUuid()
  const placement = contentTabOpenPlacement(state, worktreeId, tabId, {
    targetGroupId: options?.targetGroupId,
    afterTabId: options?.afterTabId,
    split: options?.split,
    executionHostId: options?.executionHostId
  })
  if (!placement) {
    return false
  }
  const activate = options?.activate ?? true
  // A page in this desktop's own webview: a frame-drawn server records it as this desktop's tab (L315).
  const hostClientId = page.browserRuntimeEnvironmentId === null ? readBrowserClientHostId() : null
  return openContentTabThroughLayoutOwner(state, {
    worktreeId,
    entityId: browserTab.id,
    command: {
      type: 'openBrowserTab',
      tabId,
      browserTabId: browserTab.id,
      pageId: page.id,
      profileId: browserTab.sessionProfileId ?? null,
      sessionPartition: browserTab.sessionPartition ?? null,
      ...placement,
      ...(hostClientId
        ? {
            clientHost: {
              browserHostClientId: hostClientId,
              desktopOnly: true,
              savedAt: Date.now()
            }
          }
        : {})
    },
    tabFolder:
      options?.tabFolder === undefined && options?.afterTabId
        ? { fromTabId: options.afterTabId }
        : options?.tabFolder,
    facts: { label: browserTab.title, browser: { record: browserTab, pages: [page] } },
    shown: (shownId) => {
      open.showView()
      if (!activate) {
        return
      }
      get().activateTab(shownId, { worktreeId })
      const groupId = get().unifiedTabsByWorktree[worktreeId]?.find(
        (t) => t.id === shownId
      )?.groupId
      if (groupId) {
        get().focusGroup(worktreeId, groupId)
      }
    },
    drawHere: () => {
      open.drawHere()
      return (
        get().unifiedTabsByWorktree[worktreeId]?.find(
          (t) => t.contentType === 'browser' && t.entityId === browserTab.id
        )?.id ?? null
      )
    }
  })
}
