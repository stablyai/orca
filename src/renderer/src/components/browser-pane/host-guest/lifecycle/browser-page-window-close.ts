import { useAppStore } from '@/store/index'
import { dispatchWorkspaceTabCommand } from '@/lib/workspace/tabs/workspace-tab-commands'
import { resolveBrowserWorkspaceOwner } from '@/lib/browser/workspace/browser-workspace-source-resolution'
import { BROWSER_GUEST_WINDOW_CLOSE_CHANNEL } from '../../../../../../shared/browser/guest-lifecycle/browser-guest-window-close'

// Why not saved: like Chrome, a restored tab no longer counts as opened by its page.
const pagesOpenedByPage = new Set<string>()

export function markBrowserPageOpenedByPage(pageId: string, expectedPageId?: string): void {
  pagesOpenedByPage.add(pageId)
  // Main named the tab to carry its opener's agent or CDP mark; a tab made under another id keeps it.
  if (expectedPageId && expectedPageId !== pageId) {
    void window.api.browser.adoptOpenedPageDrive({ expectedPageId, browserPageId: pageId })
  }
}

export function handleGuestWindowCloseMessage(
  pageId: string,
  webview: Pick<Electron.WebviewTag, 'canGoBack' | 'canGoForward'>,
  event: Pick<Electron.IpcMessageEvent, 'channel'>
): void {
  if (event.channel !== BROWSER_GUEST_WINDOW_CLOSE_CHANNEL) {
    return
  }
  // Why: the web's rule — a script may close a tab a page opened, or one with a single history entry.
  const closable =
    pagesOpenedByPage.has(pageId) || (!webview.canGoBack() && !webview.canGoForward())
  if (!closable) {
    return
  }
  const state = useAppStore.getState()
  const owner = resolveBrowserWorkspaceOwner(state, pageId)
  if (!owner) {
    return
  }
  const tab = (state.unifiedTabsByWorktree[owner.worktreeId] ?? []).find(
    (candidate) => candidate.contentType === 'browser' && candidate.entityId === owner.workspaceId
  )
  // A script may not discard what the user pinned or left unsent; the page's notes are all it closes.
  if (tab?.isPinned || (state.browserAnnotationsByPageId[pageId]?.length ?? 0) > 0) {
    return
  }
  pagesOpenedByPage.delete(pageId)
  if ((state.browserPagesByWorkspace[owner.workspaceId] ?? []).length > 1) {
    state.closeBrowserPage(pageId)
    return
  }
  // Why the tab itself: the floating panel's shortcut bridge only reaches its focused split.
  dispatchWorkspaceTabCommand({
    type: 'close',
    target: tab
      ? { kind: 'tab', worktreeId: owner.worktreeId, tabId: tab.id }
      : { kind: 'browser-source', sourceId: pageId }
  })
}
