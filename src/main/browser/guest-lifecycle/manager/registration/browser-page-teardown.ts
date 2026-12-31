import { browserPageEmulation } from '../../../cdp/commands/browser-page-emulation'
import { isWorkspaceDocPageId } from '../../../document-preview/doc-preview-guest-policy'
import { browserDownloadDestinationReservations } from '../../../downloads/browser-download-destination'
import { disposeGrabModeStateForPage } from '../../../element-grab/browser-grab-mode-admission'
import { noteBrowserPageGuestEvicted } from '../../../extensions/tabs-and-windows/browser-extension-unloaded-pages'
import { clearBrowserPasskeyRequestForPage } from '../../../webauthn/browser-passkey-requests'
import { closeBrowserMemoryPage } from '../../browser-page-memory'
import { cancelBrowserPagePrompts } from '../../prompts/browser-page-prompts'
import type { BrowserGuestEventForwarder } from '../browser-guest-event-forwarder'
import type { BrowserPageInputListeners } from '../browser-page-input-listeners'
import type { BrowserPageControl } from '../control/browser-page-control'
import type { BrowserPageDownloads } from '../downloads/browser-page-downloads'
import type { BrowserElementGrab } from '../grab/browser-element-grab'
import type { BrowserGuestLoadErrors } from '../navigation/browser-guest-load-errors'
import type { BrowserPendingNavigations } from '../navigation/browser-pending-navigations'
import type { BrowserTabUserAgents } from '../navigation/browser-tab-user-agents'
import type { BrowserGuestPopups } from '../popups/browser-guest-popups'
import type { BrowserPageAudio } from '../rows/browser-page-audio'
import type { BrowserPageRowState } from '../rows/browser-page-row-state'
import type { BrowserAnnotationViewportBridge } from '../viewport/browser-annotation-viewport-bridge'
import type { BrowserViewportEmulation } from '../viewport/browser-viewport-emulation'
import type { BrowserViewportRecords } from '../viewport/browser-viewport-records'
import type { WindowPageRows } from '../window-page-rows'
import { runBrowserGuestCleanupStep } from './browser-guest-cleanup-step'
import type { BrowserGuestDirectory, BrowserGuestLookup } from './browser-guest-directory'
import type { BrowserGuestPolicies } from './browser-guest-policies'
import type { BrowserGuestRetirement } from './browser-guest-retirement'

type BrowserPageTeardownDeps = {
  guests: Pick<
    BrowserGuestLookup,
    | 'guestIdByPageId'
    | 'rendererIdByPageId'
    | 'workspaceIdByPageId'
    | 'worktreeIdByPageId'
    | 'isListedAsServerPage'
  > &
    Pick<BrowserGuestDirectory, 'unbindPage' | 'clearAdmissions' | 'clearBindings'>
  policies: Pick<BrowserGuestPolicies, 'cleanUpAll'>
  retirement: Pick<BrowserGuestRetirement, 'retire'>
  inputListeners: Pick<BrowserPageInputListeners, 'currentDisposers' | 'forgetPointerListeners'>
  grab: Pick<BrowserElementGrab, 'cancelGrabOp' | 'cancelAllGrabOps'>
  control: Pick<BrowserPageControl, 'endAgentOnPage' | 'forgetAgentLeads'>
  popups: Pick<BrowserGuestPopups, 'clear'>
  records: Pick<BrowserViewportRecords, 'forgetGuest' | 'closePage' | 'clear'>
  emulation: Pick<BrowserViewportEmulation, 'forgetPage'>
  annotationBridge: Pick<BrowserAnnotationViewportBridge, 'forgetPage' | 'clear'>
  userAgents: Pick<BrowserTabUserAgents, 'clear'>
  navigations: Pick<BrowserPendingNavigations, 'forget' | 'clear'>
  loadErrors: Pick<BrowserGuestLoadErrors, 'clear'>
  rowState: Pick<BrowserPageRowState, 'clearHttpStatuses'>
  audio: Pick<BrowserPageAudio, 'notifyAudioStateChanged' | 'forgetPage'>
  guestEvents: Pick<BrowserGuestEventForwarder, 'clear'>
  downloads: Pick<BrowserPageDownloads, 'unfinishedIds' | 'cancel' | 'cancelAll' | 'clearQueued'>
  windowPageRows: Pick<WindowPageRows, 'changed' | 'forgetTab' | 'clearTabMutes'>
}

/** Takes a page down when it closes, its guest dies, its window goes or Orca quits. */
export class BrowserPageTeardown {
  constructor(private readonly deps: BrowserPageTeardownDeps) {}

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
      this.deps.audio.forgetPage(browserTabId)
      this.deps.records.closePage(browserTabId)
      browserPageEmulation.onPageClosed(browserTabId)
    }
    const wcId = this.deps.guests.guestIdByPageId.get(browserTabId)
    // A freed window page's row drops its live fields once the mapping below is gone.
    const windowPageWorktreeId =
      wcId !== undefined && !this.deps.guests.isListedAsServerPage(wcId)
        ? this.deps.guests.worktreeIdByPageId.get(browserTabId)
        : undefined
    const closedTabId =
      reason === 'page-closed' ? this.deps.guests.workspaceIdByPageId.get(browserTabId) : undefined
    const listenerDisposers = this.deps.inputListeners.currentDisposers(browserTabId)
    const downloads = this.deps.downloads.unfinishedIds(browserTabId, reason === 'page-closed')
    try {
      runBrowserGuestCleanupStep('grab', () => {
        this.deps.grab.cancelGrabOp(browserTabId, 'evicted')
        // Streamed pages never pass the renderer's close IPC, so the mode owner retires here too.
        disposeGrabModeStateForPage(browserTabId)
      })
      runBrowserGuestCleanupStep('prompts', () => cancelBrowserPagePrompts(browserTabId))
      runBrowserGuestCleanupStep('passkeys', () => clearBrowserPasskeyRequestForPage(browserTabId))
      runBrowserGuestCleanupStep('audio', () =>
        this.deps.audio.notifyAudioStateChanged(browserTabId, false)
      )
      runBrowserGuestCleanupStep('agent activity', () =>
        this.deps.control.endAgentOnPage(browserTabId)
      )
      if (wcId !== undefined) {
        runBrowserGuestCleanupStep('guest attachment', () => this.deps.retirement.retire(wcId))
      }
      for (const dispose of listenerDisposers) {
        runBrowserGuestCleanupStep('page listener', dispose)
      }
      if (reason === 'page-closed') {
        for (const downloadId of downloads) {
          runBrowserGuestCleanupStep('download', () =>
            this.deps.downloads.cancel(downloadId, 'Tab closed before download completed.')
          )
        }
      }
    } finally {
      const keepRenderer = reason !== 'page-closed' && downloads.length > 0
      if (this.deps.guests.unbindPage(browserTabId, wcId, keepRenderer)) {
        this.deps.emulation.forgetPage(browserTabId)
        this.deps.records.forgetGuest(browserTabId)
        this.deps.annotationBridge.forgetPage(browserTabId)
      }
      if (wcId !== undefined) {
        this.deps.navigations.forget(wcId)
      }
      // A closed tab's mute goes with it; a tab whose other pages stay keeps it.
      if (
        closedTabId &&
        ![...this.deps.guests.workspaceIdByPageId.values()].includes(closedTabId)
      ) {
        this.deps.windowPageRows.forgetTab(closedTabId)
      }
      this.deps.windowPageRows.changed(windowPageWorktreeId)
    }
  }

  /** Unregister only the browser guests hosted by one closing renderer window. */
  unregisterGuestsForRenderer(rendererWebContentsId: number): void {
    const ownedTabs: string[] = []
    for (const [browserTabId, ownerRendererId] of this.deps.guests.rendererIdByPageId) {
      if (ownerRendererId === rendererWebContentsId) {
        ownedTabs.push(browserTabId)
      }
    }
    for (const browserTabId of ownedTabs) {
      // Window teardown moves workspaces back to main; treat guests as destroyed, not user-closed tabs.
      this.unregisterGuest(browserTabId, 'guest-destroyed')
      noteBrowserPageGuestEvicted(browserTabId)
    }
  }

  unregisterAll(): void {
    this.deps.grab.cancelAllGrabOps('evicted')
    this.deps.downloads.cancelAll('Orca is shutting down.')
    browserDownloadDestinationReservations.clear()
    // Before the pages go: each one's refresh then reads its tab unmuted, as the window's next start shows it.
    this.deps.windowPageRows.clearTabMutes()
    for (const browserTabId of this.deps.guests.guestIdByPageId.keys()) {
      this.unregisterGuest(browserTabId)
    }
    this.deps.guests.clearAdmissions()
    this.deps.control.forgetAgentLeads()
    this.deps.policies.cleanUpAll()
    this.deps.guests.clearBindings()
    this.deps.popups.clear()
    this.deps.records.clear()
    browserPageEmulation.clear()
    this.deps.userAgents.clear()
    this.deps.navigations.clear()
    this.deps.guestEvents.clear()
    this.deps.loadErrors.clear()
    this.deps.rowState.clearHttpStatuses()
    this.deps.downloads.clearQueued()
    this.deps.inputListeners.forgetPointerListeners()
    this.deps.annotationBridge.clear()
  }
}
