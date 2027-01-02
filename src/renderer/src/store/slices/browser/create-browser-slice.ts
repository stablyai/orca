import { createBrowserAnnotationActions } from './annotations/browser-annotation-actions'
import { createBrowserPageViewportActions } from './pages/browser-page-viewport-actions'
import { createBrowserRemotePageHandleActions } from './hosts/browser-remote-page-handle-actions'
import { createBrowserProfileSwitchActions } from './profiles/browser-profile-switch-actions'
import type { StateCreator } from 'zustand'
import type { AppState, AppStoreGet } from '../../types'
import { deferAsyncActions } from '../../lazy-async-slice-actions'
import type { BrowserPageCookieImportRoute, BrowserSlice } from './browser-slice-contract'
import { createBrowserHostActions } from './hosts/browser-host-actions'
import { createBrowserTabActions } from './tabs/browser-tab-actions'
import { createBrowserCloseActions } from './cleanup/browser-close-actions'
import { createBrowserTabFocusActions } from './tabs/browser-tab-focus-actions'
import { createBrowserPageCreateActions } from './pages/browser-page-create-actions'
import { createBrowserPageConversionActions } from './pages/browser-page-conversion-actions'
import { createBrowserPageFocusActions } from './pages/browser-page-focus-actions'
import { createBrowserPageStateActions } from './pages/browser-page-state-actions'
import { createBrowserAudioActions } from './audio/browser-audio-actions'
import { createBrowserHydrationActions } from './hydration/browser-hydration-actions'
import { createBrowserManagedProfileActions } from './profiles/browser-managed-profile-actions'
import { createBrowserHistoryActions } from './history/browser-history-actions'
import {
  getBrowserSettingsHostId,
  retainCookieImportExecutionHost
} from './hosts/browser-host-state'
import { pageCookieImportHostId } from './profiles/browser-page-cookie-import-route'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { errorMessage } from '#shared/errors/error-message'

// Cookie imports never reject; a chunk that fails to load reports like a failed import.
function cookieImportLoadFailure(
  get: AppStoreGet,
  error: unknown,
  pageRoute?: BrowserPageCookieImportRoute | null
) {
  const hostId = pageCookieImportHostId(pageRoute) ?? getBrowserSettingsHostId(get())
  return retainCookieImportExecutionHost(
    { ok: false, reason: errorMessage(error) },
    hostId,
    selectExecutionHostDisplayLabel(get(), hostId),
    'client'
  )
}

export const createBrowserSlice: StateCreator<AppState, [], [], BrowserSlice> = (set, get) => ({
  browserTabsByWorktree: {},
  browserPagesByWorkspace: {},
  browserCertificateFailuresByPageId: {},
  browserAudiblePageIds: {},
  browserAudioMutedTabIds: {},
  browserAnnotationsByPageId: {},
  browserAnnotationMarkerIdsByPageId: {},
  remoteBrowserPageHandlesByPageId: {},
  clientHostedBrowserCloseIntentsByEnvironment: {},
  activeBrowserTabId: null,
  activeBrowserTabIdByWorktree: {},
  recentlyClosedBrowserTabsByWorktree: {},
  recentlyClosedBrowserPagesByWorkspace: {},
  pendingAddressBarFocusByTabId: {},
  pendingAddressBarFocusByPageId: {},
  browserSessionProfiles: [],
  pendingBrowserProfileLists: {},
  browserSessionProfilesByHostId: {},
  managedBrowserProfileStatusById: {},
  browserSessionHostIdOverride: null,
  browserSessionImportState: null,
  browserUrlHistory: [],
  workspaceDocHistory: [],
  browserHistoryPageId: null,
  detectedBrowsers: [],
  detectedBrowsersLoaded: false,
  detectedBrowsersHost: null,
  ...createBrowserHostActions(set, get),
  ...createBrowserTabActions(set, get),
  ...createBrowserCloseActions(set, get),
  ...createBrowserTabFocusActions(set, get),
  ...createBrowserPageCreateActions(set, get),
  ...createBrowserPageConversionActions(set, get),
  ...createBrowserPageFocusActions(set, get),
  ...createBrowserPageStateActions(set, get),
  ...createBrowserAudioActions(set, get),
  ...createBrowserRemotePageHandleActions(set),
  ...createBrowserPageViewportActions(set),
  ...createBrowserAnnotationActions(set),
  ...createBrowserHydrationActions(set, get),
  ...createBrowserProfileSwitchActions(set, get),
  ...createBrowserManagedProfileActions(set, get),
  ...deferAsyncActions(
    () => import('./browser-async-actions').then((m) => m.createBrowserAsyncActions(set, get)),
    [
      'fetchBrowserSessionProfiles',
      'createBrowserSessionProfile',
      'renameBrowserSessionProfile',
      'deleteBrowserSessionProfile',
      'importCookiesFromBrowser',
      'importCookiesToProfile',
      'fetchDetectedBrowsers',
      'clearBrowserProfileCookies'
    ],
    {
      fetchBrowserSessionProfiles: () => undefined,
      createBrowserSessionProfile: () => null,
      renameBrowserSessionProfile: () => null,
      deleteBrowserSessionProfile: () => false,
      importCookiesFromBrowser: (error, _profileId, _family, _profile, pageRoute) =>
        cookieImportLoadFailure(get, error, pageRoute),
      importCookiesToProfile: (error, _profileId, pageRoute) =>
        cookieImportLoadFailure(get, error, pageRoute),
      fetchDetectedBrowsers: () => undefined,
      clearBrowserProfileCookies: () => false
    }
  ),
  clearBrowserSessionImportState: () => set({ browserSessionImportState: null }),
  ...createBrowserHistoryActions(set, get)
})
