import { useState } from 'react'
import { useAppStore } from '@/store/index'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { shouldShowBrowserImportHint } from '../profile-routing/browser-import-hint-visibility'
import type { BrowserViewportPresetId } from '#shared/browser/workspaces/browser-workspace-types'
import { useBrowserMenuSiteDisplay } from './use-browser-page-site-display'
import {
  BrowserToolbarMenuDropdown,
  type BrowserToolbarPageActions
} from './browser-toolbar-menu-dropdown'
import { BrowserToolbarProfileDialogs } from '../profile-routing/browser-toolbar-profile-dialogs'
import type { BrowserChromeOverflowMenuProps } from './browser-chrome-toolbar'
import type { BrowserPageSiteDisplaySource } from './browser-page-site-display-source'
import { useBrowserPageCookieImport } from '../profile-routing/use-browser-page-cookie-import'
import { useBrowserToolbarProfiles } from '../profile-routing/use-browser-toolbar-profiles'
import { useBrowserCookieRefresh } from '../profile-routing/use-browser-cookie-refresh'
import { browserCookieImportPageSite } from '@/lib/browser/cookies/browser-cookie-import-page-site'

type BrowserToolbarMenuProps = {
  currentProfileId: string | null
  workspaceId: string
  worktreeId: string
  browserPageId: string
  viewportPresetId: BrowserViewportPresetId | null
  /** Null hides Viewport Size where the page's host can't resize it. */
  onApplyViewportPreset: ((nextId: BrowserViewportPresetId | null) => void) | null
  /** Null hides Zoom and Appearance where the page's host can't report its site settings. */
  siteDisplaySource: BrowserPageSiteDisplaySource | null
  isActive: boolean
  extensionDiscoveryTarget?: boolean
  /** A blank tab shows the import hint on its new tab page, so the tour points there instead. */
  isBlankTab: boolean
  pageActions: BrowserToolbarPageActions
  /** The Extensions › submenu, built by the toolbar that owns the pinned buttons. */
  extensionsSub: React.ReactNode
  /** Set on a server's page this desktop hosts: its profiles are that server's and its jar is its own. */
  clientHostEnvironmentId?: string | null
  /** Set on a page a server renders and streams here: Profile switches it on that server; its jar takes no imports from here. */
  streamedPage?: { environmentId: string; remotePageId: string | null } | null
  overflow: BrowserChromeOverflowMenuProps
}

export function BrowserToolbarMenu({
  currentProfileId,
  workspaceId,
  worktreeId,
  browserPageId,
  viewportPresetId,
  onApplyViewportPreset,
  siteDisplaySource,
  isActive,
  extensionDiscoveryTarget = false,
  isBlankTab,
  pageActions,
  extensionsSub,
  clientHostEnvironmentId = null,
  streamedPage = null,
  overflow
}: BrowserToolbarMenuProps): React.JSX.Element {
  const { pageRoute, detectedBrowsers, detectedBrowsersLoaded, fetchDetectedBrowsers } =
    useBrowserPageCookieImport(
      worktreeId,
      clientHostEnvironmentId ? { environmentId: clientHostEnvironmentId, browserPageId } : null
    )
  const showsCookieImport = !streamedPage
  const readPageSite = (): string | null =>
    browserCookieImportPageSite(
      useAppStore
        .getState()
        .browserPagesByWorkspace[workspaceId]?.find((page) => page.id === browserPageId)?.url
    )
  const browserSessionImportState = useAppStoreKey('browserSessionImportState')
  const browserCookieTourStepActive = useAppStoreFields(
    ['activeContextualTourId', 'activeContextualTourStepIndex'],
    (s) => s.activeContextualTourId === 'browser' && s.activeContextualTourStepIndex === 1
  )
  const browserImportHintHidden = useAppStoreKey('browserImportHintHidden')
  const persistedUIReady = useAppStoreKey('persistedUIReady')
  // Force the menu open for the tour unless a new tab page is already showing the Import hint.
  const importHintOnPage =
    isBlankTab && shouldShowBrowserImportHint({ persistedUIReady, browserImportHintHidden })
  // The picker replaces the menu it opened from, so the tour stops holding the menu while it shows.
  const [importPickerOpen, setImportPickerOpen] = useState(false)
  const shouldForceMenuOpen =
    showsCookieImport &&
    browserCookieTourStepActive &&
    isActive &&
    !importHintOnPage &&
    !importPickerOpen

  const { effectiveProfileId, profileSub, profileDialogs, loadMissingProfiles } =
    useBrowserToolbarProfiles({
      currentProfileId,
      workspaceId,
      browserPageId,
      clientHostEnvironmentId,
      streamedPage
    })
  // The tour's fallback step points at the top Import Cookies row, so it holds the menu open.
  const [menuOpen, setMenuOpen] = useState(shouldForceMenuOpen)
  const [prevShouldForceMenuOpen, setPrevShouldForceMenuOpen] = useState(shouldForceMenuOpen)
  if (prevShouldForceMenuOpen !== shouldForceMenuOpen) {
    setPrevShouldForceMenuOpen(shouldForceMenuOpen)
    setMenuOpen(shouldForceMenuOpen)
  }
  const { siteDisplay, zoomPage, setSiteColorScheme, setSiteFitWidth } = useBrowserMenuSiteDisplay(
    browserPageId,
    siteDisplaySource,
    menuOpen
  )

  const handleMenuOpenChange = (open: boolean): void => {
    if (shouldForceMenuOpen && !open) {
      return
    }
    if (open) {
      loadMissingProfiles()
    }
    setMenuOpen(open)
  }

  const cookieRefresh = useBrowserCookieRefresh({
    profileId: effectiveProfileId,
    pageRoute,
    enabled: showsCookieImport && menuOpen,
    onChooseSource: () => setImportPickerOpen(true)
  })

  return (
    <>
      <BrowserToolbarMenuDropdown
        extensionDiscoveryTarget={extensionDiscoveryTarget}
        browserPageId={browserPageId}
        menuOpen={menuOpen}
        onMenuOpenChange={handleMenuOpenChange}
        // A pinned website's profile is part of what was saved, so Edit website changes it.
        profile={pageActions.websiteItems ? null : profileSub}
        cookieImport={
          showsCookieImport
            ? {
                effectiveProfileId,
                detectedBrowsers,
                detectedBrowsersLoaded,
                onFetchDetectedBrowsers: fetchDetectedBrowsers,
                browserSessionImportState,
                pageRoute,
                readPageSite,
                pickerOpen: importPickerOpen,
                onPickerOpenChange: setImportPickerOpen,
                refreshSource: cookieRefresh.source,
                isRefreshingCookies: cookieRefresh.refreshing,
                onRefreshCookies: () => cookieRefresh.refresh(false)
              }
            : null
        }
        pageActions={pageActions}
        extensionsSub={extensionsSub}
        viewportPresetId={viewportPresetId}
        onApplyViewportPreset={onApplyViewportPreset}
        siteDisplay={siteDisplay}
        onZoomPage={zoomPage}
        onSetSiteColorScheme={setSiteColorScheme}
        onSetSiteFitWidth={setSiteFitWidth}
        overflow={overflow}
      />

      <BrowserToolbarProfileDialogs {...profileDialogs} />
    </>
  )
}
