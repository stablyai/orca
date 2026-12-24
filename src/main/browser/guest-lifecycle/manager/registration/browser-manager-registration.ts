import {
  closeBrowserMemoryPage,
  isRetiredBrowserGuest,
  bindBrowserPageMemoryInvalidation
} from '../../browser-page-memory'
import { publishBrowserGuestMetadata } from '../../navigation/browser-guest-metadata'
import { disposeGrabModeStateForPage } from '../../../element-grab/browser-grab-mode-admission'
import { webContents } from 'electron'
import { browserDownloadDestinationReservations } from '../../../downloads/browser-download-destination'
import { isWorkspaceDocPageId } from '../../../document-preview/doc-preview-guest-policy'
import { BrowserManagerGuestPolicy } from './browser-manager-guest-policy'
import { clearBrowserGuestUserAgentDemand } from '../../../identity/requests/browser-session-ua-demand'
import {
  cancelBrowserPagePrompts,
  showBrowserPagePromptsAwaitingRegistration
} from '../../prompts/browser-page-prompts'
import {
  clearBrowserPasskeyRequestForPage,
  syncBrowserPasskeyRequestForGuest
} from '../../../webauthn/browser-passkey-requests'
import { retainBrowserPageGuestOnWindowClose } from '../../../extensions/tabs-and-windows/browser-extension-unloaded-pages'

export type BrowserGuestRegistration = {
  browserPageId?: string
  browserTabId?: string
  workspaceId?: string
  worktreeId?: string
  sessionProfileId?: string | null
  webContentsId: number
  rendererWebContentsId: number
}

export abstract class BrowserManagerRegistration extends BrowserManagerGuestPolicy {
  registerGuest(
    {
      browserPageId,
      browserTabId: legacyBrowserTabId,
      workspaceId,
      worktreeId,
      sessionProfileId,
      webContentsId,
      rendererWebContentsId
    }: BrowserGuestRegistration,
    options?: { retainPreviousGuestPolicies?: boolean }
  ): boolean {
    const browserTabId = browserPageId ?? legacyBrowserTabId
    // Keep document IDs out of browsing maps: tool authorization checks documents first.
    if (
      !browserTabId ||
      isWorkspaceDocPageId(browserTabId) ||
      isRetiredBrowserGuest(browserTabId, webContentsId)
    ) {
      return false
    }
    // Cancel grabs bound to the previous surface before replacing its guest.
    this.cancelGrabOp(browserTabId, 'evicted')

    const previousCleanup = this.contextMenuCleanupByTabId.get(browserTabId)
    if (previousCleanup) {
      previousCleanup()
      this.contextMenuCleanupByTabId.delete(browserTabId)
    }

    const guest = webContents.fromId(webContentsId)
    if (!guest || guest.isDestroyed()) {
      return false
    }

    // Renderer-supplied IDs may name privileged windows; accept only webviews.
    if (guest.getType() !== 'webview') {
      return false
    }
    if (!this.policyAttachedGuestIds.has(webContentsId)) {
      // Trust only webviews that passed attach-time policy installation.
      return false
    }

    // Why: dispose before updating the renderer map so an active swipe clears on the previous renderer.
    const previousShortcutCleanup = this.shortcutForwardingCleanupByTabId.get(browserTabId)
    if (previousShortcutCleanup) {
      this.shortcutForwardingCleanupByTabId.delete(browserTabId)
      previousShortcutCleanup()
    }

    const previousWebContentsId = this.webContentsIdByTabId.get(browserTabId)
    if (previousWebContentsId !== undefined && previousWebContentsId !== webContentsId) {
      if (options?.retainPreviousGuestPolicies) {
        // A staged swap must be able to restore this still-live guest on failure.
        this.tabIdByWebContentsId.delete(previousWebContentsId)
      } else {
        this.cleanupGuestPolicyAttachment(previousWebContentsId)
      }
      this.viewportPresetByTabId.delete(browserTabId)
      this.viewportScrollStateByTabId.delete(browserTabId)
    }
    this.webContentsIdByTabId.set(browserTabId, webContentsId)
    this.tabIdByWebContentsId.set(webContentsId, browserTabId)
    if (workspaceId) {
      this.workspaceIdByPageId.set(browserTabId, workspaceId)
    }
    this.sessionProfileIdByPageId.set(browserTabId, sessionProfileId ?? null)
    this.rendererWebContentsIdByTabId.set(browserTabId, rendererWebContentsId)
    bindBrowserPageMemoryInvalidation(browserTabId, guest, rendererWebContentsId, () =>
      this.notifyGuestDiscardProtection(browserTabId, guest)
    )
    if (worktreeId) {
      this.worktreeIdByTabId.set(browserTabId, worktreeId)
    }
    this.certificateTrustController?.onGuestRegistered(webContentsId, browserTabId)
    this.siteDisplayController?.onGuestRegistered(guest, sessionProfileId ?? null)
    // Earlier audio events had no page; this report also cues the renderer to re-apply a tab's mute.
    this.notifyAudioStateChanged(browserTabId, guest.isCurrentlyAudible())
    this.notifyGuestDiscardProtection(browserTabId, guest)
    publishBrowserGuestMetadata(guest)

    this.setupContextMenu(browserTabId, guest)
    this.setupGrabShortcut(browserTabId, guest)
    this.setupShortcutForwarding(browserTabId, guest)
    this.setupMouseWheelZoomForwarding(browserTabId, guest)
    this.setupTargetUrlForwarding(browserTabId, guest)
    this.flushPendingLoadFailure(browserTabId, webContentsId)
    this.flushPendingLoadStall(browserTabId, webContentsId)
    this.flushPendingPermissionEvents(browserTabId, webContentsId)
    this.flushPendingPopupEvents(browserTabId, webContentsId)
    this.flushPendingDownloadRequests(browserTabId, webContentsId)
    const rendererContext = this.getRendererContextForGuest(webContentsId)
    showBrowserPagePromptsAwaitingRegistration(webContentsId, rendererContext)
    syncBrowserPasskeyRequestForGuest(webContentsId, rendererContext)
    // Events before registration named no page; the row reads the page whole now.
    this.windowPageRows.changed(worktreeId)
    return true
  }

  unregisterGuest(
    browserTabId: string,
    reason: 'page-closed' | 'guest-destroyed' = 'page-closed'
  ): void {
    // Document pages retire by grant revocation; this path must not cancel their grabs.
    if (isWorkspaceDocPageId(browserTabId)) {
      return
    }
    if (reason === 'page-closed') {
      closeBrowserMemoryPage(browserTabId)
      this.mutedOffscreenPageIds.delete(browserTabId)
      this.setHeldAgentViewport(browserTabId, null)
      this.paneViewportByTabId.delete(browserTabId)
      this.transientAgentViewportTabIds.delete(browserTabId)
    }
    const wcId = this.webContentsIdByTabId.get(browserTabId)
    // A freed window page's row drops its live fields once the mapping below is gone.
    const windowPageWorktreeId =
      wcId !== undefined && !this.isListedAsServerPage(wcId)
        ? this.worktreeIdByTabId.get(browserTabId)
        : undefined
    const closedTabId =
      reason === 'page-closed' ? this.workspaceIdByPageId.get(browserTabId) : undefined
    const disposers = [
      this.contextMenuCleanupByTabId,
      this.grabShortcutCleanupByTabId,
      this.shortcutForwardingCleanupByTabId,
      this.mouseWheelZoomCleanupByTabId,
      this.targetUrlCleanupByTabId
    ].map((owners) => ({ owners, dispose: owners.get(browserTabId) }))
    const downloads: string[] = []
    for (const [downloadId, download] of this.downloadsById) {
      if (download.browserTabId === browserTabId && !download.terminalEvent) {
        downloads.push(downloadId)
      }
    }
    try {
      this.completeGuestCleanup('grab', () => {
        this.cancelGrabOp(browserTabId, 'evicted')
        // Streamed pages never pass the renderer's close IPC, so the mode owner retires here too.
        disposeGrabModeStateForPage(browserTabId)
      })
      this.completeGuestCleanup('prompts', () => cancelBrowserPagePrompts(browserTabId))
      this.completeGuestCleanup('passkeys', () => clearBrowserPasskeyRequestForPage(browserTabId))
      this.completeGuestCleanup('audio', () => this.notifyAudioStateChanged(browserTabId, false))
      this.completeGuestCleanup('agent activity', () => this.agentActivity.end(browserTabId))
      if (wcId !== undefined) {
        this.completeGuestCleanup('guest attachment', () => this.cleanupGuestPolicyAttachment(wcId))
      }
      for (const { owners, dispose } of disposers) {
        if (owners.get(browserTabId) === dispose) {
          owners.delete(browserTabId)
        }
        this.completeGuestCleanup('page listener', () => dispose?.())
      }
      if (reason === 'page-closed') {
        for (const downloadId of downloads) {
          this.completeGuestCleanup('download', () =>
            this.cancelDownloadInternal(downloadId, 'Tab closed before download completed.')
          )
        }
      }
    } finally {
      if (wcId !== undefined && this.tabIdByWebContentsId.get(wcId) === browserTabId) {
        this.tabIdByWebContentsId.delete(wcId)
      }
      const current = this.webContentsIdByTabId.get(browserTabId)
      // A disposer may synchronously install a replacement under this logical page.
      if (current === undefined || current === wcId) {
        this.webContentsIdByTabId.delete(browserTabId)
        if (reason === 'page-closed' || !downloads.length) {
          this.rendererWebContentsIdByTabId.delete(browserTabId)
        }
        this.workspaceIdByPageId.delete(browserTabId)
        this.sessionProfileIdByPageId.delete(browserTabId)
        this.worktreeIdByTabId.delete(browserTabId)
        this.viewportOpsByTabId.delete(browserTabId)
        this.viewportPresetByTabId.delete(browserTabId)
        this.viewportScrollStateByTabId.delete(browserTabId)
        this.annotationViewportBridgeOpsByTabId.delete(browserTabId)
      }
      if (wcId !== undefined) {
        this.pendingNavigationByGuestId.delete(wcId)
      }
      // A closed tab's mute goes with it; a tab whose other pages stay keeps it.
      if (closedTabId && ![...this.workspaceIdByPageId.values()].includes(closedTabId)) {
        this.windowPageRows.forgetTab(closedTabId)
      }
      this.windowPageRows.changed(windowPageWorktreeId)
    }
  }

  // Headless serve uses offscreen contents without renderer webview bindings.
  registerOffscreenGuest({
    browserPageId,
    worktreeId,
    sessionProfileId,
    webContentsId
  }: {
    browserPageId: string
    worktreeId?: string
    sessionProfileId?: string | null
    webContentsId: number
  }): boolean {
    if (isWorkspaceDocPageId(browserPageId)) {
      return false
    }
    const guest = webContents.fromId(webContentsId)
    if (!guest || guest.isDestroyed()) {
      return false
    }
    // Main owns load-failure reporting for pages without renderer listeners.
    this.offscreenGuestIds.add(webContentsId)
    this.attachGuestPolicies(guest)
    const previousWebContentsId = this.webContentsIdByTabId.get(browserPageId)
    if (previousWebContentsId !== undefined && previousWebContentsId !== webContentsId) {
      this.cleanupGuestPolicyAttachment(previousWebContentsId)
      this.viewportPresetByTabId.delete(browserPageId)
      this.viewportScrollStateByTabId.delete(browserPageId)
    }
    this.webContentsIdByTabId.set(browserPageId, webContentsId)
    this.tabIdByWebContentsId.set(webContentsId, browserPageId)
    this.sessionProfileIdByPageId.set(browserPageId, sessionProfileId ?? null)
    if (worktreeId) {
      this.worktreeIdByTabId.set(browserPageId, worktreeId)
    }
    this.certificateTrustController?.onGuestRegistered(webContentsId, browserPageId)
    // Saved site zoom and color scheme apply to every page of the profile, not only pane webviews.
    this.siteDisplayController?.onGuestRegistered(guest, sessionProfileId ?? null)
    if (this.mutedOffscreenPageIds.has(browserPageId)) {
      guest.setAudioMuted(true)
    }
    this.onOffscreenGuestRegistered(browserPageId, webContentsId)
    return true
  }

  /** Unregister only the browser guests hosted by one closing renderer window. */
  unregisterGuestsForRenderer(rendererWebContentsId: number): void {
    const ownedTabs = [...this.rendererWebContentsIdByTabId.entries()]
      .filter(([, ownerRendererId]) => ownerRendererId === rendererWebContentsId)
      .map(([browserTabId]) => browserTabId)
    for (const browserTabId of ownedTabs) {
      const guest = webContents.fromId(this.webContentsIdByTabId.get(browserTabId) ?? -1)
      // Window teardown moves workspaces back to main; treat guests as destroyed, not user-closed tabs.
      retainBrowserPageGuestOnWindowClose(browserTabId, guest)
      this.unregisterGuest(browserTabId, 'guest-destroyed')
    }
  }

  unregisterAll(): void {
    this.grabSessionController.cancelAll('evicted')
    for (const downloadId of this.downloadsById.keys()) {
      this.cancelDownloadInternal(downloadId, 'Orca is shutting down.')
    }
    browserDownloadDestinationReservations.clear()
    // Before the pages go: each one's refresh then reads its tab unmuted, as the window's next start shows it.
    this.windowPageRows.clearTabMutes()
    for (const browserTabId of this.webContentsIdByTabId.keys()) {
      this.unregisterGuest(browserTabId)
    }
    this.policyAttachedGuestIds.clear()
    this.agentLedGuestIds.clear()
    this.offscreenGuestIds.clear()
    this.viewerStreamedPopupGuestIds.clear()
    // Also clean up guests attached before registration.
    for (const [guestId, cleanup] of this.policyCleanupByGuestId) {
      clearBrowserGuestUserAgentDemand(guestId)
      cleanup()
    }
    this.policyCleanupByGuestId.clear()
    this.tabIdByWebContentsId.clear()
    this.popupOwnerContextByGuestId.clear()
    this.pageInitiatedTabBudgetByRootGuestId.clear()
    this.worktreeIdByTabId.clear()
    this.sessionProfileIdByPageId.clear()
    this.viewportPresetByTabId.clear()
    this.viewportScrollStateByTabId.clear()
    this.agentViewportByTabId.clear()
    this.paneViewportByTabId.clear()
    this.transientAgentViewportTabIds.clear()
    this.cdpUserAgentOverrideStateByGuestId.clear()
    this.pendingNavigationByGuestId.clear()
    this.pendingLoadFailuresByGuestId.clear()
    this.pendingLoadStallsByGuestId.clear()
    this.loadStallPageIdByGuestId.clear()
    this.loadErrorsByGuestId.clear()
    this.clearedLoadErrorsByGuestId.clear()
    this.httpStatusByGuestId.clear()
    this.pendingPermissionEventsByGuestId.clear()
    this.pendingPopupEventsByGuestId.clear()
    this.pendingDownloadIdsByGuestId.clear()
    this.mouseWheelZoomCleanupByTabId.clear()
    this.targetUrlCleanupByTabId.clear()
    this.annotationViewportBridgeOpsByTabId.clear()
  }
}
