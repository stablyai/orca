import { toast } from 'sonner'
import { requestBrowserFocus } from '@/components/browser-pane/host-guest/input/browser-focus'
import { browserPageActivationFailureMessage } from '@/components/tab-bar/create-entry/open-tab-selection-routing'
import {
  activateBrowserPagePaletteResult,
  type BrowserPagePaletteActivationTarget
} from '@/lib/browser/palette/browser-page-palette-activation'
import { useAppStore } from '@/store/index'
import { findPage } from '@/store/slices/browser/pages/browser-page-records'

/** A background-opened page, pinned to its browser tab and the host that tab runs on. */
export type BackgroundLinkPage = BrowserPagePaletteActivationTarget

/** The page an open reported, as it stands now; null when it is not a live page of that workspace. */
export function backgroundLinkPage(worktreeId: string, pageId: string): BackgroundLinkPage | null {
  const state = useAppStore.getState()
  const page = findPage(state.browserPagesByWorkspace, pageId)
  const tab = page
    ? (state.unifiedTabsByWorktree[worktreeId] ?? []).find(
        (candidate) =>
          candidate.contentType === 'browser' && candidate.entityId === page.workspaceId
      )
    : undefined
  if (!page || page.worktreeId !== worktreeId || !tab) {
    return null
  }
  return {
    worktreeId,
    workspaceId: page.workspaceId,
    pageId,
    ...(tab.executionHostId ? { executionHostId: tab.executionHostId } : {})
  }
}

/** Brings the page forward as a foreground open would: its workspace and tab, then focus in it.
 *  A page closed since then is reported, never swapped for whatever its workspace shows. */
export function revealBackgroundLinkPage(page: BackgroundLinkPage): void {
  const activation = activateBrowserPagePaletteResult(page)
  if (activation.status === 'activated') {
    requestBrowserFocus({ pageId: activation.pageId, target: activation.focusTarget })
    return
  }
  // A blocked activation already told the user why.
  if (activation.status === 'failed') {
    toast.error(browserPageActivationFailureMessage(activation.reason))
  }
}
