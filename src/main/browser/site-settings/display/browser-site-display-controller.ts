import {
  applyGuestColorScheme,
  releaseGuestColorSchemeLease,
  type GuestColorSchemeLease
} from './browser-site-color-scheme-lease'
import { getBrowserSiteDisplay, updateBrowserSiteDisplay } from './browser-site-display-store'
import { fitGuestPageWidth } from './browser-page-fit-width-script'
import { holdBrowserPinchZoom } from '../../guest-lifecycle/input/browser-pinch-zoom'
import {
  browserSiteDisplayKey,
  type BrowserPageSiteDisplay,
  type BrowserSiteColorScheme,
  type BrowserSiteDisplay
} from '#shared/browser/site-settings/browser-site-display'
import {
  DEFAULT_BROWSER_PAGE_ZOOM_LEVEL,
  nextBrowserPageZoomLevel,
  normalizeBrowserPageZoomLevel,
  type BrowserPageZoomDirection
} from '#shared/browser/site-settings/browser-page-zoom'
import type { PersistedUIState } from '#shared/orca-profiles/persisted-ui-state-types'

type TrackedGuest = {
  guest: Electron.WebContents
  profileId: string | null
  fallbackColorScheme?: BrowserSiteColorScheme
  /** Sticky once fitted so BFcache restores after toggling fit off still clean up. */
  fitWidthUsed: boolean
  stopWatchingDomReady: () => void
  colorScheme: GuestColorSchemeLease | null
}

const ZOOM_EPSILON = 1e-6

export class BrowserSiteDisplayController {
  private readonly guests = new Map<number, TrackedGuest>()
  private defaultZoomLevel = DEFAULT_BROWSER_PAGE_ZOOM_LEVEL

  /** Restore page zoom when Electron propagates an Orca UI zoom change to webviews. */
  followZoomSettings(ui: {
    getUI: () => PersistedUIState
    onUIChanged: (listener: (ui: PersistedUIState) => void) => () => void
  }): void {
    let { uiZoomLevel, browserDefaultZoomLevel } = ui.getUI()
    this.defaultZoomLevel = normalizeBrowserPageZoomLevel(browserDefaultZoomLevel)
    ui.onUIChanged((next) => {
      if (
        next.uiZoomLevel === uiZoomLevel &&
        next.browserDefaultZoomLevel === browserDefaultZoomLevel
      ) {
        return
      }
      ;({ uiZoomLevel, browserDefaultZoomLevel } = next)
      this.defaultZoomLevel = normalizeBrowserPageZoomLevel(browserDefaultZoomLevel)
      this.reapplyZoom()
    })
  }

  onGuestRegistered(guest: Electron.WebContents, profileId: string | null): void {
    guest.setZoomMode('isolated')
    const previous = this.guests.get(guest.id)
    previous?.stopWatchingDomReady()
    // dom-ready follows Electron's post-commit copy of the embedder zoom.
    const onDomReady = (): void => {
      this.applyZoom(guest.id)
      this.applySavedFitWidth(guest.id)
    }
    guest.on('dom-ready', onDomReady)
    this.guests.set(guest.id, {
      guest,
      profileId: previous?.fallbackColorScheme ? previous.profileId : (profileId ?? 'default'),
      fitWidthUsed: previous?.fitWidthUsed ?? false,
      stopWatchingDomReady: () => guest.off('dom-ready', onDomReady),
      colorScheme: previous?.colorScheme ?? null,
      fallbackColorScheme: previous?.fallbackColorScheme
    })
    if (!previous?.fallbackColorScheme) {
      this.applyColorScheme(guest.id)
    }
    this.applyZoom(guest.id)
    // The dom-ready registration fallback runs after the event this would otherwise wait for.
    this.applySavedFitWidth(guest.id)
  }

  /** Each admitted document needs its effective media before authored scripts, even on reload. */
  onGuestDocumentStart(
    guest: Electron.WebContents,
    document: { url: string; profileId: string | null; colorScheme: BrowserSiteColorScheme }
  ): void {
    if (guest.isDestroyed()) {
      return
    }
    let tracked = this.guests.get(guest.id)
    if (!tracked) {
      tracked = {
        guest,
        profileId: null,
        fitWidthUsed: false,
        stopWatchingDomReady: () => {},
        colorScheme: null
      }
      this.guests.set(guest.id, tracked)
    }
    tracked.profileId = document.profileId
    tracked.fallbackColorScheme = document.colorScheme
    this.applyColorScheme(guest.id, document.url)
  }

  setGuestColorSchemeFallback(
    guest: Electron.WebContents,
    colorScheme: BrowserSiteColorScheme | undefined
  ): void {
    const tracked = this.guests.get(guest.id)
    if (!tracked) {
      return
    }
    if (tracked.fallbackColorScheme === colorScheme) {
      return
    }
    tracked.fallbackColorScheme = colorScheme
    this.applyColorScheme(guest.id)
  }

  onGuestRetired(guestId: number): void {
    this.releaseColorScheme(guestId)
    const tracked = this.guests.get(guestId)
    this.guests.delete(guestId)
    if (tracked && !tracked.guest.isDestroyed()) {
      tracked.stopWatchingDomReady()
    }
  }

  // Apply the committed site's scheme before document scripts read prefers-color-scheme.
  onMainFrameNavigationCommitted(guestId: number): void {
    this.applyColorScheme(guestId)
    const tracked = this.guests.get(guestId)
    if (!tracked || tracked.guest.isDestroyed()) {
      return
    }
    // A PDF puts its page in manual zoom, and the page after it would keep the PDF's scale and ignore ours.
    if (tracked.guest.getZoomMode() !== 'isolated') {
      tracked.guest.setZoomMode('isolated')
    }
    this.applyZoom(guestId)
    const display = this.getPageDisplay(guestId)
    if (tracked.guest.isLoadingMainFrame()) {
      // Normal navigations apply on dom-ready; only BFcache restores commit with a loaded frame.
      return
    }
    if (display?.fitWidth) {
      this.applyFitWidth(guestId, true, display.site)
    } else if (tracked.fitWidthUsed) {
      this.applyFitWidth(guestId, false)
    }
  }

  /** Restore saved/default page zoom for tracked guests, optionally scoped to one host window. */
  reapplyZoom(hostWebContentsId?: number): void {
    for (const [guestId, tracked] of this.guests) {
      if (
        hostWebContentsId !== undefined &&
        tracked.guest.hostWebContents?.id !== hostWebContentsId
      ) {
        continue
      }
      this.applyZoom(guestId)
    }
  }

  getPageDisplay(guestId: number, documentUrl?: string): BrowserPageSiteDisplay | null {
    const tracked = this.guests.get(guestId)
    if (!tracked) {
      return null
    }
    const site = browserSiteDisplayKey(documentUrl ?? tracked.guest.getURL())
    const saved = site && tracked.profileId ? getBrowserSiteDisplay(tracked.profileId, site) : {}
    return {
      site,
      zoomLevel: saved.zoomLevel ?? this.defaultZoomLevel,
      siteHasZoom: saved.zoomLevel !== undefined,
      colorScheme: saved.colorScheme ?? null,
      fitWidth: saved.fitWidth === true
    }
  }

  /** A zoom step is an explicit scale, so it turns fit-width off. */
  zoomPage(guestId: number, direction: BrowserPageZoomDirection): BrowserPageSiteDisplay | null {
    const display = this.getPageDisplay(guestId)
    const { guest, profileId } = this.guests.get(guestId) ?? {}
    if (guest && direction === 'reset') {
      // Letting go at once: this only returns a pinched page to 1x.
      holdBrowserPinchZoom(guest)()
    }
    if (!display?.site || !profileId) {
      return display
    }
    // Step from saved zoom; Electron may have overwritten the live level with Orca UI zoom.
    const next = nextBrowserPageZoomLevel(display.zoomLevel, direction, this.defaultZoomLevel)
    const zoomLevel = next === this.defaultZoomLevel ? undefined : next
    const zoomChanged = zoomLevel !== (display.siteHasZoom ? display.zoomLevel : undefined)
    const fitChanged = display.fitWidth
    if (!zoomChanged && !fitChanged) {
      return display
    }
    const patch: Partial<BrowserSiteDisplay> = {}
    if (zoomChanged) {
      patch.zoomLevel = zoomLevel
    }
    if (fitChanged) {
      patch.fitWidth = undefined
    }
    updateBrowserSiteDisplay(profileId, display.site, patch)
    this.forEachSiteGuest(profileId, display.site, (siteGuestId) => {
      if (zoomChanged) {
        this.applyZoom(siteGuestId)
      }
      if (fitChanged) {
        this.applyFitWidth(siteGuestId, false)
      }
    })
    return this.getPageDisplay(guestId)
  }

  setColorScheme(
    guestId: number,
    colorScheme: BrowserSiteColorScheme | null
  ): BrowserPageSiteDisplay | null {
    const display = this.getPageDisplay(guestId)
    const profileId = this.guests.get(guestId)?.profileId
    if (!display?.site || !profileId || display.colorScheme === colorScheme) {
      return display
    }
    updateBrowserSiteDisplay(profileId, display.site, { colorScheme: colorScheme ?? undefined })
    this.forEachSiteGuest(profileId, display.site, (siteGuestId) =>
      this.applyColorScheme(siteGuestId)
    )
    return this.getPageDisplay(guestId)
  }

  setFitWidth(guestId: number, fitWidth: boolean): BrowserPageSiteDisplay | null {
    const display = this.getPageDisplay(guestId)
    const profileId = this.guests.get(guestId)?.profileId
    if (!display?.site || !profileId || display.fitWidth === fitWidth) {
      return display
    }
    updateBrowserSiteDisplay(profileId, display.site, { fitWidth: fitWidth || undefined })
    this.forEachSiteGuest(profileId, display.site, (siteGuestId) =>
      this.applyFitWidth(siteGuestId, fitWidth, display.site)
    )
    return this.getPageDisplay(guestId)
  }

  private applySavedFitWidth(guestId: number): void {
    const display = this.getPageDisplay(guestId)
    if (display?.fitWidth) {
      this.applyFitWidth(guestId, true, display.site)
    }
  }

  private applyFitWidth(guestId: number, fitWidth: boolean, site: string | null = null): void {
    const tracked = this.guests.get(guestId)
    if (tracked && !tracked.guest.isDestroyed()) {
      if (fitWidth) {
        tracked.fitWidthUsed = true
      }
      fitGuestPageWidth(tracked.guest, fitWidth, site)
    }
  }

  private forEachSiteGuest(
    profileId: string,
    site: string,
    apply: (guestId: number) => void
  ): void {
    for (const [guestId, tracked] of this.guests) {
      if (
        tracked.profileId === profileId &&
        browserSiteDisplayKey(tracked.guest.getURL()) === site
      ) {
        apply(guestId)
      }
    }
  }

  private applyZoom(guestId: number): void {
    const tracked = this.guests.get(guestId)
    if (!tracked?.profileId || tracked.guest.isDestroyed()) {
      return
    }
    const level = this.getPageDisplay(guestId)?.zoomLevel ?? this.defaultZoomLevel
    // Chromium shares zoom per host; avoid no-op writes that can reset another profile's tab.
    if (Math.abs(tracked.guest.getZoomLevel() - level) > ZOOM_EPSILON) {
      tracked.guest.setZoomLevel(level)
    }
  }

  private applyColorScheme(guestId: number, documentUrl?: string): void {
    const tracked = this.guests.get(guestId)
    if (!tracked || tracked.guest.isDestroyed()) {
      return
    }
    const colorScheme =
      this.getPageDisplay(guestId, documentUrl)?.colorScheme ?? tracked.fallbackColorScheme
    applyGuestColorScheme({
      guest: tracked.guest,
      colorScheme,
      current: tracked.colorScheme,
      // Look up by guestId so a re-registration's replacement record receives detach cleanup.
      setLease: (next) => {
        const live = this.guests.get(guestId)
        if (live) {
          live.colorScheme = next
        }
      }
    })
  }

  private releaseColorScheme(guestId: number): void {
    const tracked = this.guests.get(guestId)
    if (!tracked?.colorScheme) {
      return
    }
    const state = tracked.colorScheme
    tracked.colorScheme = null
    releaseGuestColorSchemeLease(state)
  }
}

export const browserSiteDisplayController = new BrowserSiteDisplayController()
