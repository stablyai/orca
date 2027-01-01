import type { PreloadApi } from '../../../../../preload/api-types'
import { translate } from '@/i18n/i18n'
import { noopUnsubscribe } from '../web-storage'
import type { BrowserCookieRefreshTarget } from '#shared/browser/cookies/browser-cookie-refresh'

function desktopOnlyExtensionsResult(): { ok: false; error: string } {
  return {
    ok: false,
    error: translate(
      'settings.browser.extensions.desktopOnly',
      'Browser extensions run only in the Orca desktop app.'
    )
  }
}

export function createBrowserApi(): NonNullable<Partial<PreloadApi>['browser']> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a partial stub; withFallback in web-preload-api answers every browser member it omits.
  return {
    preparePageAttach: () => Promise.reject(new Error('Browser pages require desktop')),
    onPageAttachFailed: () => () => {},
    reportGuestVisibility: () => {},
    reportGuestReadFavicon: () => {},
    refuseGuestIdleDiscard: () => {},
    onGuestIdleDiscardDue: () => () => {},
    reserveGuestDiscard: async () => false,
    acknowledgeGuestRemoval: async () => false,
    wakeClientPage: async () => false,
    registerGuest: () => Promise.resolve(false),
    isGuestRegistered: () => Promise.resolve(false),
    repairGuestRegistration: () => Promise.resolve(false),
    unregisterGuest: () => Promise.resolve(),
    getGuestDiscardProtection: () => Promise.resolve(null),
    onGuestDiscardProtectionChanged: () => () => {},
    openDevTools: () => Promise.resolve(false),
    setViewportOverride: () => Promise.resolve(false),
    reportViewportScrollState: () => {},
    setAnnotationViewportBridge: () => Promise.resolve(false),
    onGuestLoadFailed: () => noopUnsubscribe,
    onCertificateFailureChanged: () => noopUnsubscribe,
    onPasskeyRequestChanged: () => noopUnsubscribe,
    listPasskeyRequests: () => Promise.resolve([]),
    cancelPasskeyRequest: () => Promise.resolve(false),
    onSignInImportOfferChanged: () => noopUnsubscribe,
    listSignInImportOffers: () => Promise.resolve([]),
    respondSignInImportOffer: () => Promise.resolve(false),
    proceedCertificate: () => Promise.resolve({ ok: false, reason: 'missing' }),
    onPermissionDenied: () => noopUnsubscribe,
    onPopup: () => noopUnsubscribe,
    onDownloadRequested: () => noopUnsubscribe,
    onDownloadProgress: () => noopUnsubscribe,
    onDownloadFinished: () => noopUnsubscribe,
    onContextMenuRequested: () => noopUnsubscribe,
    onTargetUrlChanged: () => noopUnsubscribe,
    onContextMenuDismissed: () => noopUnsubscribe,
    onNavigationUpdate: () => noopUnsubscribe,
    onActivateView: () => noopUnsubscribe,
    onPaneFocus: () => noopUnsubscribe,
    onOpenLinkInOrcaTab: () => noopUnsubscribe,
    cancelDownload: () => Promise.resolve(false),
    copyServerDownload: () =>
      Promise.reject(new Error('Saving a server download is unavailable in paired web clients.')),
    cancelServerDownloadCopy: () => Promise.resolve(false),
    setGrabMode: () =>
      Promise.resolve({
        ok: false,
        error: translate(
          'auto.web.web.preload.api.31bea294d5',
          'Grab mode is unavailable in the web client.'
        )
      }),
    awaitGrabSelection: () =>
      Promise.resolve({
        ok: false,
        error: translate(
          'auto.web.web.preload.api.31bea294d5',
          'Grab mode is unavailable in the web client.'
        )
      }),
    cancelGrab: () => Promise.resolve(false),
    setGrabLabelAvoidArea: () => Promise.resolve(false),
    grabPickedElementPresent: () => Promise.resolve(null),
    captureSelectionScreenshot: () =>
      Promise.resolve({
        ok: false,
        error: translate(
          'auto.web.web.preload.api.8dfcb7a351',
          'Selection screenshots are unavailable in the web client.'
        )
      }),
    extractHoverPayload: () =>
      Promise.resolve({
        ok: false,
        error: translate(
          'auto.web.web.preload.api.275a776357',
          'Hover extraction is unavailable in the web client.'
        )
      }),
    navigateGrabSelection: () =>
      Promise.resolve({
        ok: false,
        reason: 'DOM navigation is unavailable in the web client.'
      }),
    captureCleanPage: () => Promise.resolve(null),
    onGrabModeToggle: () => noopUnsubscribe,
    onGrabPolicyRetired: () => noopUnsubscribe,
    onGrabActionShortcut: () => noopUnsubscribe,
    onGuestEscape: () => noopUnsubscribe,
    sessionListProfiles: () => Promise.resolve([]),
    sessionGetDefaultProfile: () => Promise.resolve(null),
    onSessionProfilesChanged: () => noopUnsubscribe,
    // Web clients render remote workspaces through the server; no local SSH routing exists.
    prepareSshWorkspacePartition: () =>
      Promise.reject(new Error('browser_local_route_unavailable')),
    sessionCreateProfile: () => Promise.resolve(null),
    sessionDeleteProfile: () => Promise.resolve(false),
    sessionRenameProfile: () => Promise.resolve(null),
    sessionSetDefaultProfile: () => Promise.resolve(null),
    sessionImportCookies: () =>
      Promise.resolve({
        ok: false,
        summary: null,
        error: translate(
          'auto.web.web.preload.api.67ec964791',
          'Cookie import is unavailable in the web client.'
        )
      }),
    sessionImportCookiesForClientHost: () => Promise.resolve(null),
    sessionResolvePartition: () => Promise.resolve(null),
    sessionDetectBrowsers: () => Promise.resolve([]),
    sessionDetectBrowsersForClientHost: () => Promise.resolve(null),
    sessionImportFromBrowserForClientHost: () => Promise.resolve(null),
    sessionClientRouteImportSources: () => Promise.resolve({}),
    sessionImportFromBrowser: () =>
      Promise.resolve({
        ok: false,
        summary: null,
        error: translate(
          'auto.web.web.preload.api.67ec964791',
          'Cookie import is unavailable in the web client.'
        )
      }),
    sessionListSourceSites: () =>
      Promise.resolve({
        ok: false as const,
        reason: translate(
          'browser.import.unavailableInWeb',
          'Browser data import is unavailable in the web client.'
        )
      }),
    sessionCookieRefreshSource: (target: BrowserCookieRefreshTarget) =>
      Promise.resolve(target?.environmentId ? null : { source: null }),
    sessionRefreshCookies: (target: BrowserCookieRefreshTarget) =>
      Promise.resolve(
        target?.environmentId && !target.browserPageId
          ? null
          : {
              ok: false as const,
              reason: translate(
                'browser.import.unavailableInWeb',
                'Browser data import is unavailable in the web client.'
              )
            }
      ),
    sessionImportSources: undefined,
    sessionImportDataFromBrowser: () =>
      Promise.resolve({
        ok: false as const,
        reason: translate(
          'browser.import.unavailableInWeb',
          'Browser data import is unavailable in the web client.'
        )
      }),
    sessionGoogleCookieClearTarget: () => Promise.resolve(null),
    sessionClearGoogleCookies: () => Promise.resolve('unverified' as const),
    sessionClearCookies: () => Promise.resolve(false),
    sessionClearCookiesForClientHost: () => Promise.resolve(null),
    sessionClearCookiesForSshHost: () => Promise.resolve(false),
    sitePermissionsList: () => Promise.resolve([]),
    sitePermissionsSet: () => Promise.reject(new Error('Not available in the web client')),
    notifyActiveTabChanged: () => Promise.resolve(false),
    extensionsList: () => Promise.resolve({ active: false, extensions: [] }),
    extensionsSetEnabled: () => Promise.resolve(desktopOnlyExtensionsResult()),
    extensionsRemove: () => Promise.resolve(desktopOnlyExtensionsResult()),
    extensionsLoadUnpacked: () => Promise.resolve(desktopOnlyExtensionsResult()),
    extensionsReload: () => Promise.resolve(desktopOnlyExtensionsResult()),
    extensionsOpenOptions: () => Promise.resolve(desktopOnlyExtensionsResult()),
    extensionsReviewUpdate: () => Promise.resolve(desktopOnlyExtensionsResult()),
    onExtensionsChanged: () => noopUnsubscribe,
    extensionsToolbarState: () => Promise.resolve(null),
    extensionsSetPinned: () => Promise.resolve(desktopOnlyExtensionsResult()),
    extensionsActivateAction: () => Promise.resolve(desktopOnlyExtensionsResult()),
    extensionsPageIcon: () => Promise.resolve(null),
    onExtensionsToolbarChanged: () => noopUnsubscribe,
    onExtensionsPopupRequested: () => noopUnsubscribe,
    onRequestTabActivate: () => noopUnsubscribe,
    replyTabActivate: () => {},
    extensionsInstallFromWebStore: () =>
      Promise.resolve({ status: 'failed', error: desktopOnlyExtensionsResult().error }),
    onExtensionInstallPrompt: () => noopUnsubscribe,
    onExtensionInstallPromptClosed: () => noopUnsubscribe,
    respondExtensionInstallPrompt: () => Promise.resolve(false),
    extensionsContextMenuClick: () => Promise.resolve(false),
    extensionsActionContextMenu: () => Promise.resolve(null)
  } as unknown as NonNullable<Partial<PreloadApi>['browser']>
}

export function createEmulatorApi(): NonNullable<Partial<PreloadApi>['emulator']> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a partial stub; withFallback in web-preload-api answers every emulator member it omits.
  return {
    onPaneFocus: () => noopUnsubscribe,
    onAutoAttach: () => noopUnsubscribe,
    onSessionEnded: () => noopUnsubscribe,
    startFrameStream: () => Promise.reject(new Error('Mobile emulator is unavailable on web.')),
    stopFrameStream: () => Promise.resolve(),
    startVideoStream: () => Promise.reject(new Error('Mobile emulator is unavailable on web.')),
    stopVideoStream: () => Promise.resolve(),
    onFrameStreamFrame: () => noopUnsubscribe,
    onFrameStreamError: () => noopUnsubscribe
  } as unknown as NonNullable<Partial<PreloadApi>['emulator']>
}
