import { isRetiredBrowserGuest, bindBrowserPageMemoryInvalidation } from '../../browser-page-memory'
import { publishBrowserGuestMetadata } from '../../navigation/browser-guest-metadata'
import { webContents } from 'electron'
import { browserPageEmulation } from '../../../cdp/commands/browser-page-emulation'
import { isWorkspaceDocPageId } from '../../../document-preview/doc-preview-guest-policy'
import type { BrowserPageInputListeners } from '../browser-page-input-listeners'
import { showBrowserPagePromptsAwaitingRegistration } from '../../prompts/browser-page-prompts'
import { syncBrowserPasskeyRequestForGuest } from '../../../webauthn/browser-passkey-requests'
import type { BrowserCertificateTrustController } from '../../../certificate-trust/browser-certificate-trust-controller'
import type { BrowserSiteDisplayController } from '../../../site-settings/display/browser-site-display-controller'
import type { BrowserGuestEventForwarder } from '../browser-guest-event-forwarder'
import type { BrowserPageDownloads } from '../downloads/browser-page-downloads'
import type { BrowserElementGrab } from '../grab/browser-element-grab'
import type { BrowserPageAudio } from '../rows/browser-page-audio'
import type { BrowserPageViewports } from '../viewport/browser-page-viewports'
import type { BrowserViewportRecords } from '../viewport/browser-viewport-records'
import type { WindowPageRows } from '../window-page-rows'
import type { BrowserGuestDirectory, BrowserGuestLookup } from './browser-guest-directory'
import type { BrowserGuestMemoryProtection } from './browser-guest-memory-protection'
import type { BrowserGuestPolicies } from './browser-guest-policies'
import type { BrowserGuestRetirement } from './browser-guest-retirement'

export type BrowserGuestRegistration = {
  browserPageId?: string
  browserTabId?: string
  workspaceId?: string
  worktreeId?: string
  sessionProfileId?: string | null
  webContentsId: number
  rendererWebContentsId: number
}

export type OffscreenBrowserGuestRegistration = {
  browserPageId: string
  worktreeId?: string
  sessionProfileId?: string | null
  webContentsId: number
}

type BrowserPageRegistrationDeps = {
  guests: Pick<
    BrowserGuestLookup,
    'guestIdByPageId' | 'policyAttachedGuestIds' | 'getRendererContextForGuest'
  > &
    Pick<BrowserGuestDirectory, 'bindPage' | 'unbindGuest' | 'markOffscreen'>
  policies: Pick<BrowserGuestPolicies, 'attachGuestPolicies'>
  retirement: Pick<BrowserGuestRetirement, 'retire'>
  inputListeners: Pick<
    BrowserPageInputListeners,
    'attach' | 'detachContextMenu' | 'detachShortcutForwarding'
  >
  grab: Pick<BrowserElementGrab, 'cancelGrabOp'>
  records: Pick<BrowserViewportRecords, 'forgetGuest'>
  viewports: Pick<BrowserPageViewports, 'reapplyViewportSoon'>
  audio: Pick<BrowserPageAudio, 'notifyAudioStateChanged' | 'isServerPageMuted'>
  memory: Pick<BrowserGuestMemoryProtection, 'notify'>
  guestEvents: Pick<BrowserGuestEventForwarder, 'flushPending'>
  downloads: Pick<BrowserPageDownloads, 'flushQueued'>
  windowPageRows: Pick<WindowPageRows, 'changed'>
  certificateTrust: () => Pick<BrowserCertificateTrustController, 'onGuestRegistered'> | null
  siteDisplay: () => Pick<BrowserSiteDisplayController, 'onGuestRegistered'> | null
}

/** Binds a page to its guest, once that guest passed admission. */
export class BrowserPageRegistration {
  constructor(private readonly deps: BrowserPageRegistrationDeps) {}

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
    this.deps.grab.cancelGrabOp(browserTabId, 'evicted')

    this.deps.inputListeners.detachContextMenu(browserTabId)

    const guest = webContents.fromId(webContentsId)
    if (!guest || guest.isDestroyed()) {
      return false
    }

    // Renderer-supplied IDs may name privileged windows; accept only webviews.
    if (guest.getType() !== 'webview') {
      return false
    }
    if (!this.deps.guests.policyAttachedGuestIds.has(webContentsId)) {
      // Trust only webviews that passed attach-time policy installation.
      return false
    }

    // Why: dispose before updating the renderer map so an active swipe clears on the previous renderer.
    this.deps.inputListeners.detachShortcutForwarding(browserTabId)

    const previousWebContentsId = this.deps.guests.guestIdByPageId.get(browserTabId)
    if (previousWebContentsId !== undefined && previousWebContentsId !== webContentsId) {
      if (options?.retainPreviousGuestPolicies) {
        // A staged swap must be able to restore this still-live guest on failure.
        this.deps.guests.unbindGuest(previousWebContentsId)
      } else {
        this.deps.retirement.retire(previousWebContentsId)
      }
      this.deps.records.forgetGuest(browserTabId)
    }
    this.deps.guests.bindPage({
      browserPageId: browserTabId,
      guestId: webContentsId,
      sessionProfileId: sessionProfileId ?? null,
      rendererId: rendererWebContentsId,
      workspaceId,
      worktreeId
    })
    bindBrowserPageMemoryInvalidation(browserTabId, guest, rendererWebContentsId, () =>
      this.deps.memory.notify(browserTabId, guest)
    )
    this.deps.certificateTrust()?.onGuestRegistered(webContentsId, browserTabId)
    this.deps.siteDisplay()?.onGuestRegistered(guest, sessionProfileId ?? null)
    void browserPageEmulation.onGuestRegistered(guest, browserTabId)
    // Earlier audio events had no page; this report also cues the renderer to re-apply a tab's mute.
    this.deps.audio.notifyAudioStateChanged(browserTabId, guest.isCurrentlyAudible())
    this.deps.memory.notify(browserTabId, guest)
    publishBrowserGuestMetadata(guest)

    this.deps.inputListeners.attach(browserTabId, guest)
    this.deps.guestEvents.flushPending(browserTabId, webContentsId)
    this.deps.downloads.flushQueued(browserTabId, webContentsId)
    const rendererContext = this.deps.guests.getRendererContextForGuest(webContentsId)
    showBrowserPagePromptsAwaitingRegistration(webContentsId, rendererContext)
    syncBrowserPasskeyRequestForGuest(webContentsId, rendererContext)
    // Events before registration named no page; the row reads the page whole now.
    this.deps.windowPageRows.changed(worktreeId)
    return true
  }

  // Headless serve uses offscreen contents without renderer webview bindings.
  registerOffscreenGuest({
    browserPageId,
    worktreeId,
    sessionProfileId,
    webContentsId
  }: OffscreenBrowserGuestRegistration): boolean {
    if (isWorkspaceDocPageId(browserPageId)) {
      return false
    }
    const guest = webContents.fromId(webContentsId)
    if (!guest || guest.isDestroyed()) {
      return false
    }
    // Main owns load-failure reporting for pages without renderer listeners.
    this.deps.guests.markOffscreen(webContentsId)
    this.deps.policies.attachGuestPolicies(guest)
    const previousWebContentsId = this.deps.guests.guestIdByPageId.get(browserPageId)
    if (previousWebContentsId !== undefined && previousWebContentsId !== webContentsId) {
      this.deps.retirement.retire(previousWebContentsId)
      this.deps.records.forgetGuest(browserPageId)
    }
    this.deps.guests.bindPage({
      browserPageId,
      guestId: webContentsId,
      sessionProfileId: sessionProfileId ?? null,
      worktreeId
    })
    this.deps.certificateTrust()?.onGuestRegistered(webContentsId, browserPageId)
    // Saved site zoom and color scheme apply to every page of the profile, not only pane webviews.
    this.deps.siteDisplay()?.onGuestRegistered(guest, sessionProfileId ?? null)
    void browserPageEmulation.onGuestRegistered(guest, browserPageId)
    if (this.deps.audio.isServerPageMuted(browserPageId)) {
      guest.setAudioMuted(true)
    }
    // No pane reapplies a held size on load, so a swapped-in guest gets it here.
    this.deps.viewports.reapplyViewportSoon(webContentsId)
    return true
  }
}
