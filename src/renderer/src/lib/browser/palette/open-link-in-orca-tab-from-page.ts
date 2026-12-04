import { useAppStore } from '@/store/index'
import { markBrowserPageOpenedByPage } from '@/components/browser-pane/host-guest/lifecycle/browser-page-window-close'
import { findVisibleBrowserLinkTarget } from '../navigation/visible-browser-link-target'
import { openUrlInTabBesideBrowserPage } from './browser-page-tab-opening'
import {
  isClientHostedBrowserSourcePage,
  openClientHostedUrlBesideBrowserPage
} from './open-client-hosted-link-beside-page'

/** A page main asked to open a link in a new Orca tab, under `newPageId` when main named one. */
export function openLinkInOrcaTabFromPage({
  browserPageId,
  url,
  activate,
  newPageId
}: {
  browserPageId: string
  url: string
  activate?: boolean
  newPageId?: string
}): void {
  // Main holds a slot for the id it named until a tab registers under it or none ever can.
  const releaseNewPageId = (): void => {
    if (newPageId) {
      void window.api.browser.releaseExpectedPageDrive({ browserPageId: newPageId })
    }
  }
  const store = useAppStore.getState()
  const sourcePage = Object.values(store.browserPagesByWorkspace)
    .flat()
    .find((page) => page.id === browserPageId)
  if (!sourcePage) {
    releaseNewPageId()
    return
  }
  // Client-hosted guests live on this desktop, so a paired worktree must not drop their popups.
  if (isClientHostedBrowserSourcePage(browserPageId)) {
    openClientHostedUrlBesideBrowserPage({
      sourcePageId: browserPageId,
      worktreeId: sourcePage.worktreeId,
      url,
      activate: activate ?? true,
      browserPageId: newPageId,
      onOpened: markBrowserPageOpenedByPage
    })
    return
  }
  const placement = findVisibleBrowserLinkTarget(store, sourcePage.worktreeId)
  const openedPageId = openUrlInTabBesideBrowserPage({
    sourcePageId: browserPageId,
    worktreeId: sourcePage.worktreeId,
    url,
    activate: activate ?? true,
    placement,
    browserPageId: newPageId
  })
  if (!openedPageId) {
    releaseNewPageId()
    return
  }
  markBrowserPageOpenedByPage(openedPageId)
  if (placement && activate !== false) {
    store.focusGroup(sourcePage.worktreeId, placement.targetGroupId)
  }
}
