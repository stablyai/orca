// Commands that skip page admission, which waits for the page's main-frame load first.
export const BROWSER_COMMANDS_WITHOUT_PAGE_ADMISSION: ReadonlySet<string> = new Set([
  // Page admission waits for the load; zoom must apply while the page is still loading.
  'browserZoom',
  'browserSiteDisplay',
  'browserSetSiteColorScheme',
  'browserSetSiteFitWidth',
  // Page admission waits for the main-frame load, the very load a stop ends.
  'browserStop',
  // Chrome finds while a page loads; the stop must also reach a page that is still loading.
  'browserFindInPage',
  'browserStopFindInPage',
  // A presence check must leave a dormant page dormant; a cancel must reach work held behind a load.
  'browserGrabPickedPresent',
  'browserGrabCancel',
  // A right-click menu acts on the page as the person sees it, loaded or not.
  'browserReplaceMisspelling',
  'browserAddWordToDictionary',
  'browserSaveImage',
  'browserReadImage',
  // A playing page may still be loading; mute must reach it then too.
  'browserSetAudioMuted',
  // Viewers stream loading and failed pages; admission waits up to 30s and rejects on load failure.
  'browserScreencast',
  'browserTabList',
  // A teammate's own list: their client pages alone, never a page operation.
  'browserOwnListTabs',
  'browserTabCurrent',
  'browserTabAnnotations',
  'browserTabClose',
  'browserTabCreate',
  'browserOpenUrlOnClient',
  'browserProfileList',
  'browserProfileCreate',
  'browserProfileDelete',
  'browserProfileSetDefault',
  'browserCloseServerPagesOfMissingProfiles',
  'browserProfileDetectBrowsers',
  'browserProfileImportFromBrowser',
  'browserProfileListSourceSites',
  'browserProfileReadSourceCookies',
  'browserProfileCookieRefreshSource',
  'browserProfileRefreshCookies',
  'browserProfileClearGoogleCookies',
  'browserProfileClearDefaultCookies',
  'browserProfileClearCookies'
])
