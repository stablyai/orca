import type { BrowserSliceGet, BrowserSliceSet } from './browser-slice-contract'
import { createBrowserCookieImportActions } from './profiles/browser-cookie-import-actions'
import { createBrowserProfileListActions } from './profiles/browser-profile-list-actions'
import { createBrowserProfileImportActions } from './profiles/browser-profile-import-actions'

// Promise-only browser actions; create-browser-slice.ts loads this chunk on first call instead of at boot.
export function createBrowserAsyncActions(set: BrowserSliceSet, get: BrowserSliceGet) {
  return {
    ...createBrowserProfileListActions(set, get),
    ...createBrowserCookieImportActions(set, get),
    ...createBrowserProfileImportActions(set, get)
  }
}
