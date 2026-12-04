import { useAppStore } from '@/store/index'
import { findPage, findWorkspace } from '@/store/slices/browser/pages/browser-page-records'
import { redactKagiSessionToken } from '../../../../../shared/browser/navigation/browser-url'
import { resolveBrowserSourceUnifiedTab } from '../workspace/browser-workspace-source-resolution'
import type { BrowserLinkPlacement } from '../navigation/visible-browser-link-target'
import { requestBrowserFocus } from '@/components/browser-pane/host-guest/input/browser-focus'

export function openUrlInTabBesideBrowserPage(args: {
  sourcePageId: string
  worktreeId: string
  url: string
  activate: boolean
  placement?: BrowserLinkPlacement
  /** The id main named the tab by, so its guest registers already marked. */
  browserPageId?: string
}): string | null {
  const { sourcePageId, worktreeId, url, activate, placement, browserPageId } = args
  const store = useAppStore.getState()
  const sourcePage = findPage(store.browserPagesByWorkspace, sourcePageId)
  // Why: inherit the opener's cookie jar; the default profile would silently cross profiles.
  const sourceTab = sourcePage
    ? findWorkspace(store.browserTabsByWorktree, sourcePage.workspaceId)
    : null
  const sourceUnifiedTab = resolveBrowserSourceUnifiedTab(store, sourcePageId, worktreeId)
  const created = store.createBrowserTab(worktreeId, url, {
    // Why: a Kagi private-session search URL carries a token; only the stored URL is redacted.
    title: redactKagiSessionToken(url),
    activate,
    ...(browserPageId ? { browserPageId } : {}),
    ...placement,
    ...(sourceUnifiedTab ? { afterTabId: sourceUnifiedTab.id } : {}),
    ...(sourceUnifiedTab?.executionHostId
      ? { executionHostId: sourceUnifiedTab.executionHostId }
      : {}),
    // Why: an SSH page is pinned local (null); omitting it would infer the server's streamed pane.
    ...(sourcePage?.browserRuntimeEnvironmentId !== undefined
      ? { browserRuntimeEnvironmentId: sourcePage.browserRuntimeEnvironmentId }
      : {}),
    ...(sourceTab
      ? {
          sessionProfileId: sourceTab.sessionProfileId,
          sessionPartition: sourceTab.sessionPartition
        }
      : {})
  })
  // Why: keyboard focus follows a foreground tab, so Cmd/Ctrl+W closes it instead of its opener.
  if (activate && created.activePageId) {
    requestBrowserFocus({ pageId: created.activePageId, target: 'webview' })
  }
  return created.activePageId ?? null
}
