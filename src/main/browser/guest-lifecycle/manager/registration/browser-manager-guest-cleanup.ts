import { BrowserManagerGuestNavigationPolicy } from '../navigation/browser-manager-guest-navigation-policy'
import { webContents } from 'electron'
import { clearBrowserGuestUserAgentDemand } from '../../../identity/requests/browser-session-ua-demand'
import { clearBrowserPageMemoryInvalidation } from '../../browser-page-memory'
import { clearBrowserGuestHttpAuthCredentials } from '../../prompts/browser-http-auth-credentials'

export abstract class BrowserManagerGuestCleanup extends BrowserManagerGuestNavigationPolicy {
  protected collectGuestDownloads(tab: string, closing: boolean): string[] {
    const ids: string[] = []
    for (const [id, download] of this.downloadsById) {
      if (download.browserTabId === tab && !download.terminalEvent) {
        // Capture the closing window before a disposer can register a replacement tab.
        if (closing && download.deferredRendererId === undefined) {
          download.deferredRendererId =
            this.rendererWebContentsIdByTabId.get(tab) ?? download.rendererWebContentsId
        }
        ids.push(id)
      }
    }
    return ids
  }

  protected completeGuestCleanup(stage: string, cleanup: () => void): void {
    try {
      cleanup()
    } catch {
      console.warn('[BrowserManager] Guest cleanup failed:', stage)
    }
  }

  protected cleanupGuestPolicyAttachment(guestWebContentsId: number): void {
    const browserTabId = this.tabIdByWebContentsId.get(guestWebContentsId)
    const openerId = this.popupOwnerContextByGuestId.get(guestWebContentsId)?.rootGuestWebContentsId
    if (browserTabId) {
      clearBrowserPageMemoryInvalidation(browserTabId, guestWebContentsId)
    }
    const isPrimaryGuest = browserTabId !== undefined
    if (browserTabId && this.webContentsIdByTabId.get(browserTabId) === guestWebContentsId) {
      this.webContentsIdByTabId.delete(browserTabId)
    }
    this.tabIdByWebContentsId.delete(guestWebContentsId)
    const policyCleanup = this.policyCleanupByGuestId.get(guestWebContentsId)
    this.policyCleanupByGuestId.delete(guestWebContentsId)
    this.policyAttachedGuestIds.delete(guestWebContentsId)
    this.releaseAgentLead(guestWebContentsId)
    this.offscreenGuestIds.delete(guestWebContentsId)
    this.viewerStreamedPopupGuestIds.delete(guestWebContentsId)
    this.popupOwnerContextByGuestId.delete(guestWebContentsId)
    this.pageInitiatedTabBudgetByRootGuestId.delete(guestWebContentsId)
    this.cdpUserAgentOverrideStateByGuestId.delete(guestWebContentsId)
    clearBrowserGuestUserAgentDemand(guestWebContentsId)
    clearBrowserGuestHttpAuthCredentials(guestWebContentsId)
    this.pendingNavigationByGuestId.delete(guestWebContentsId)
    // Revoke popup authorization as soon as the owner retires, before child destruction.
    if (isPrimaryGuest) {
      for (const [popupGuestId, owner] of this.popupOwnerContextByGuestId) {
        if (owner.rootGuestWebContentsId === guestWebContentsId) {
          this.popupOwnerContextByGuestId.delete(popupGuestId)
          this.viewerStreamedPopupGuestIds.delete(popupGuestId)
        }
      }
    }
    this.pendingLoadFailuresByGuestId.delete(guestWebContentsId)
    this.pendingLoadStallsByGuestId.delete(guestWebContentsId)
    this.loadErrorsByGuestId.delete(guestWebContentsId)
    this.clearedLoadErrorsByGuestId.delete(guestWebContentsId)
    this.httpStatusByGuestId.delete(guestWebContentsId)
    this.remoteTabFaviconUrlByGuestId.delete(guestWebContentsId)
    this.pendingPermissionEventsByGuestId.delete(guestWebContentsId)
    this.pendingPopupEventsByGuestId.delete(guestWebContentsId)
    this.completeGuestCleanup('certificate trust', () =>
      this.certificateTrustController?.onGuestRetired(guestWebContentsId)
    )
    this.completeGuestCleanup('site display', () =>
      this.siteDisplayController?.onGuestRetired(guestWebContentsId)
    )
    this.completeGuestCleanup('policies', () => policyCleanup?.())
    this.completeGuestCleanup('popup opener', () => {
      const opener = openerId === undefined ? null : webContents.fromId(openerId)
      if (opener) {
        this.invalidateGuestMemoryProtection(opener)
      }
    })
    this.completeGuestCleanup('pending downloads', () =>
      this.cancelPendingDownloadsForGuest(guestWebContentsId)
    )
  }
}
