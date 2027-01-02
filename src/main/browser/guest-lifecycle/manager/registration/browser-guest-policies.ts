import { clearBrowserGuestUserAgentDemand } from '../../../identity/requests/browser-session-ua-demand'
import { installBrowserGuestMetadata } from '../../navigation/browser-guest-metadata'
import { BROWSING_GUEST_POLICY } from './browser-guest-policy-profile'
import type { BrowserGuestPolicy } from './browser-guest-policy-profile'
import type { PopupOwnerContext } from '../../popups/browser-popup-ownership'
import type { BrowserCertificateTrustController } from '../../../certificate-trust/browser-certificate-trust-controller'
import type { BrowserGuestDevTools } from '../devtools/browser-guest-devtools'
import type { BrowserGuestEventForwarder } from '../browser-guest-event-forwarder'
import type { BrowserManagerSettings } from '../browser-manager-settings'
import type { BrowserGuestLoadErrors } from '../navigation/browser-guest-load-errors'
import type { BrowserGuestNavigationPolicy } from '../navigation/browser-guest-navigation-policy'
import type { BrowserPendingNavigations } from '../navigation/browser-pending-navigations'
import type { BrowserTabUserAgents } from '../navigation/browser-tab-user-agents'
import type { BrowserGuestPopups } from '../popups/browser-guest-popups'
import type { BrowserPageAudio } from '../rows/browser-page-audio'
import type { BrowserViewportRecords } from '../viewport/browser-viewport-records'
import { runBrowserGuestCleanupStep } from './browser-guest-cleanup-step'
import type { BrowserGuestDirectory, BrowserGuestLookup } from './browser-guest-directory'
import type { BrowserGuestMemoryProtection } from './browser-guest-memory-protection'
import { allowPageUnload } from '../../navigation/browser-guest-unload-policy'
import {
  installDocPreviewGuestPolicy,
  readDocPreviewGuestBoundPageId,
  getWorkspaceDocPageGuest
} from '../../../document-preview/doc-preview-guest-policy'
import { attachWorkspaceDocGuestInput } from '../../../document-preview/doc-preview-guest-input'
import { setupGuestEscapeForwarding } from '../../input/shortcuts/browser-guest-escape-forwarding'
import { installGuestDevToolsCloseShortcut } from '../../devtools/browser-guest-devtools-close-shortcut'
import {
  installBrowserGuestDiscardProtection,
  readBrowserGuestDiscardProtection
} from './browser-guest-discard-protection'
import { readBrowserGuestSemanticVisibility } from './browser-guest-idle-protection'
import { trackBrowserGuestDocument } from '../../browser-guest-document'
import { getBrowserPageIdleDiscard } from '../../browser-page-idle-discard'
import { installBrowserNavigationStallWatchdog } from '../navigation/browser-navigation-stall-watchdog'
import { attachGuestFileProtocolRequestGate } from '../../../sessions/requests/browser-session-request-gate'

type BrowserGuestPoliciesDeps = {
  guests: Pick<
    BrowserGuestLookup,
    | 'guestIdByPageId'
    | 'pageIdByGuestId'
    | 'policyAttachedGuestIds'
    | 'offscreenGuestIds'
    | 'rendererForPage'
  > &
    Pick<BrowserGuestDirectory, 'admit' | 'setPopupOwner'>
  settings: () => BrowserManagerSettings | undefined
  certificateTrust: () => Pick<BrowserCertificateTrustController, 'hasFailureForGuest'> | null
  popups: Pick<BrowserGuestPopups, 'install'>
  navigationPolicy: Pick<BrowserGuestNavigationPolicy, 'install'>
  navigations: Pick<BrowserPendingNavigations, 'targetUrl'>
  loadErrors: Pick<BrowserGuestLoadErrors, 'get' | 'report'>
  userAgents: Pick<BrowserTabUserAgents, 'forgetOverride'>
  records: Pick<BrowserViewportRecords, 'recordDetachedViewport'>
  memory: Pick<BrowserGuestMemoryProtection, 'invalidate'>
  audio: Pick<BrowserPageAudio, 'watch'>
  guestEvents: Pick<BrowserGuestEventForwarder, 'reportLoadStall'>
  devTools: Pick<BrowserGuestDevTools, 'closeForGuest' | 'retireGuest'>
  hasActiveGrabOp: (browserPageId: string) => boolean
  /** Retires a destroyed document guest, which no browsing page shows. */
  retireGuest: (guestId: number) => void
}

/** Admits each guest once: installs the policies its kind needs and keeps how to take them off. */
export class BrowserGuestPolicies {
  private readonly cleanupByGuestId = new Map<number, () => void>()

  constructor(private readonly deps: BrowserGuestPoliciesDeps) {}

  /** The guest's cleanup, which only the caller now runs. */
  takeCleanup(guestId: number): (() => void) | undefined {
    const cleanup = this.cleanupByGuestId.get(guestId)
    this.cleanupByGuestId.delete(guestId)
    return cleanup
  }

  /** Also cleans up guests attached before registration. */
  cleanUpAll(): void {
    for (const [guestId, cleanup] of this.cleanupByGuestId) {
      clearBrowserGuestUserAgentDemand(guestId)
      cleanup()
    }
    this.cleanupByGuestId.clear()
  }

  // Detaching clears UA and device metrics; invalidate both cached records.
  private trackDebuggerDetach(guest: Electron.WebContents): () => void {
    const onDetach = (): void => {
      this.deps.userAgents.forgetOverride(guest.id)
      const browserTabId = this.deps.guests.pageIdByGuestId.get(guest.id)
      if (browserTabId) {
        this.deps.records.recordDetachedViewport(browserTabId, guest)
      }
      this.deps.memory.invalidate(guest)
    }
    try {
      guest.debugger.on('detach', onDetach)
    } catch {
      /* debugger may be unavailable */
    }
    return () => {
      try {
        guest.debugger.off('detach', onDetach)
      } catch {
        /* guest may already be destroyed */
      }
    }
  }

  attachGuestPolicies(
    guest: Electron.WebContents,
    inheritedOwnerContext: PopupOwnerContext | null = null,
    policy: BrowserGuestPolicy = BROWSING_GUEST_POLICY
  ): void {
    if (this.deps.guests.policyAttachedGuestIds.has(guest.id)) {
      return
    }
    this.deps.guests.admit(guest.id)
    // All profiles share attachment bookkeeping used by registration and teardown.
    if (policy.profile === 'workspace-doc') {
      this.attachWorkspaceDocGuestPolicies(guest, policy.host)
      return
    }
    if (inheritedOwnerContext) {
      this.deps.guests.setPopupOwner(guest.id, inheritedOwnerContext)
    }
    const disposeDetachTracking = this.trackDebuggerDetach(guest)
    const disposePopupPolicy = this.deps.popups.install(guest)
    const disposeNavigationPolicy = this.deps.navigationPolicy.install(guest)
    const disposeFileProtocolGate = attachGuestFileProtocolRequestGate(guest)
    const disposeDiscardProtection = installBrowserGuestDiscardProtection(guest, (rearmIdle) => {
      this.deps.memory.invalidate(guest)
      if (rearmIdle && readBrowserGuestSemanticVisibility(guest) === false) {
        const pageId = this.deps.guests.pageIdByGuestId.get(guest.id)
        if (pageId && this.deps.guests.guestIdByPageId.get(pageId) === guest.id) {
          getBrowserPageIdleDiscard().rearm(pageId)
        }
      }
    })
    const disposeStallWatchdog = installBrowserNavigationStallWatchdog(guest, (stall) =>
      this.deps.guestEvents.reportLoadStall(guest.id, stall)
    )
    const disposeDocumentTracking = trackBrowserGuestDocument(guest)
    const invalidate = (): void => this.deps.memory.invalidate(guest)
    const inPageNavigation = (_event: Electron.Event, _url: string, mainFrame: boolean): void => {
      if (mainFrame) {
        invalidate()
      }
    }
    guest.on('did-stop-loading', invalidate)
    guest.on('did-navigate', invalidate)
    guest.on('did-navigate-in-page', inPageNavigation)
    guest.on('devtools-closed', invalidate)
    guest.on('devtools-opened', invalidate)
    const disposeMetadata = this.deps.guests.offscreenGuestIds.has(guest.id)
      ? () => {}
      : installBrowserGuestMetadata({
          guest,
          resolveOwner: () => this.deps.guests.pageIdByGuestId.get(guest.id),
          readLoadError: () => this.deps.loadErrors.get(guest.id) ?? null,
          hasCertificateFailure: () =>
            this.deps.certificateTrust()?.hasFailureForGuest(guest.id) ?? false,
          reportErrorPage: () => {
            const attemptedUrl = this.deps.navigations.targetUrl(guest.id) ?? 'about:blank'
            this.deps.loadErrors.report(
              guest.id,
              -1,
              'This site could not be reached.',
              attemptedUrl
            )
          },
          send: (state) =>
            this.deps.guests
              .rendererForPage(state.browserPageId)
              ?.send('browser:guest-metadata', state)
        })
    const disposeAudio = this.deps.audio.watch(guest)
    const disposeDevToolsCloseShortcut = installGuestDevToolsCloseShortcut({
      guest,
      getKeybindings: () => this.deps.settings()?.keybindings,
      closeDevTools: () => this.deps.devTools.closeForGuest(guest)
    })
    const disposeEscapeForwarding = setupGuestEscapeForwarding({
      guest,
      resolveTarget: () => {
        const browserPageId = this.deps.guests.pageIdByGuestId.get(guest.id)
        const renderer = browserPageId ? this.deps.guests.rendererForPage(browserPageId) : null
        return browserPageId && renderer ? { browserPageId, renderer } : null
      },
      hasActiveGrabOp: (browserPageId) => this.deps.hasActiveGrabOp(browserPageId)
    })

    this.cleanupByGuestId.set(guest.id, () => {
      for (const dispose of [
        disposeDetachTracking,
        disposePopupPolicy,
        disposeNavigationPolicy,
        disposeFileProtocolGate,
        disposeDiscardProtection,
        disposeStallWatchdog,
        disposeDocumentTracking,
        disposeMetadata,
        () => guest.off('did-stop-loading', invalidate),
        () => guest.off('did-navigate', invalidate),
        () => guest.off('did-navigate-in-page', inPageNavigation),
        () => guest.off('devtools-closed', invalidate),
        () => guest.off('devtools-opened', invalidate),
        disposeDevToolsCloseShortcut,
        disposeEscapeForwarding,
        disposeAudio
      ]) {
        runBrowserGuestCleanupStep('policy listener', dispose)
      }
      this.deps.devTools.retireGuest(guest.id)
    })
  }

  /** Document guests share teardown without installing browsing navigation or popup policies. */
  private attachWorkspaceDocGuestPolicies(
    guest: Electron.WebContents,
    host: Electron.WebContents
  ): void {
    const disposeDocPolicy = installDocPreviewGuestPolicy(guest, host)
    const publishProtection = (rearmIdle?: boolean): void => {
      const pageId = readDocPreviewGuestBoundPageId(guest)
      if (!pageId || host.isDestroyed() || getWorkspaceDocPageGuest(pageId, host.id) !== guest) {
        return
      }
      if (rearmIdle && readBrowserGuestSemanticVisibility(guest) === false) {
        getBrowserPageIdleDiscard().rearm(pageId)
      }
      host.send('browser:guest-discard-protection-changed', {
        browserPageId: pageId,
        ...readBrowserGuestDiscardProtection(guest)
      })
    }
    const disposeDiscardProtection = installBrowserGuestDiscardProtection(
      guest,
      publishProtection,
      'document'
    )
    publishProtection()
    const disposeInput = attachWorkspaceDocGuestInput({
      guest,
      host,
      hasActiveGrabOp: (browserPageId) => this.deps.hasActiveGrabOp(browserPageId),
      getKeybindings: () => this.deps.settings()?.keybindings,
      getFloatingWorkspaceShortcutsActive: () =>
        this.deps.settings()?.floatingWorkspaceShortcutsActive === true
    })
    const handleDestroyed = (): void => {
      this.deps.retireGuest(guest.id)
    }
    guest.on('destroyed', handleDestroyed)
    guest.on('will-prevent-unload', allowPageUnload)
    this.cleanupByGuestId.set(guest.id, () => {
      disposeDocPolicy()
      disposeDiscardProtection()
      disposeInput()
      try {
        guest.off('destroyed', handleDestroyed)
        guest.off('will-prevent-unload', allowPageUnload)
      } catch {
        // guest may already be destroyed
      }
    })
  }
}
