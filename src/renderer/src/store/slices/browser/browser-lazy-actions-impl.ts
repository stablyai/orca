import type { BrowserSlice, BrowserSliceGet, BrowserSliceSet } from './browser-slice-contract'
import { createBrowserCookieImportActions } from './profiles/browser-cookie-import-actions'
import { createBrowserProfileImportActions } from './profiles/browser-profile-import-actions'
import { createBrowserProfileListActions } from './profiles/browser-profile-list-actions'
import { createBrowserProfileSwitchActions } from './profiles/browser-profile-switch-actions'

export type BrowserLazyActions = Pick<
  BrowserSlice,
  | 'switchBrowserTabProfile'
  | 'fetchBrowserSessionProfiles'
  | 'createBrowserSessionProfile'
  | 'deleteBrowserSessionProfile'
  | 'importCookiesToProfile'
  | 'fetchDetectedBrowsers'
  | 'importCookiesFromBrowser'
  | 'clearBrowserProfileCookies'
>

export function createBrowserLazyActions(
  set: BrowserSliceSet,
  get: BrowserSliceGet
): BrowserLazyActions {
  return {
    ...createBrowserProfileSwitchActions(set, get),
    ...createBrowserProfileListActions(set, get),
    ...createBrowserProfileImportActions(set, get),
    ...createBrowserCookieImportActions(set, get)
  }
}
