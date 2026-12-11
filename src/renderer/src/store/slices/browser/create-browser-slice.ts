import { createBrowserAnnotationActions } from './annotations/browser-annotation-actions'
import { createBrowserPageViewportActions } from './pages/browser-page-viewport-actions'
import { createBrowserRemotePageHandleActions } from './hosts/browser-remote-page-handle-actions'
import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import type { BrowserLazyActions } from './browser-lazy-actions-impl'
import type { BrowserSlice } from './browser-slice-contract'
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

export const createBrowserSlice: StateCreator<AppState, [], [], BrowserSlice> = (set, get) => {
  let loaded: BrowserLazyActions | null = null
  let pending: Promise<BrowserLazyActions> | null = null

  const loadActions = (): Promise<BrowserLazyActions> => {
    if (loaded) {
      return Promise.resolve(loaded)
    }
    if (!pending) {
      pending = import('./browser-lazy-actions-impl').then(({ createBrowserLazyActions }) => {
        loaded = createBrowserLazyActions(set, get)
        return loaded
      })
    }
    return pending
  }

  return {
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
    ...createBrowserManagedProfileActions(set, get),
    ...createBrowserHistoryActions(set, get),
    switchBrowserTabProfile: (...args) => {
      if (loaded) {
        loaded.switchBrowserTabProfile(...args)
        return
      }
      void loadActions().then((actions) => actions.switchBrowserTabProfile(...args))
    },
    fetchBrowserSessionProfiles: async (...args) =>
      (await loadActions()).fetchBrowserSessionProfiles(...args),
    createBrowserSessionProfile: async (...args) =>
      (await loadActions()).createBrowserSessionProfile(...args),
    deleteBrowserSessionProfile: async (...args) =>
      (await loadActions()).deleteBrowserSessionProfile(...args),
    importCookiesToProfile: async (...args) =>
      (await loadActions()).importCookiesToProfile(...args),
    clearBrowserSessionImportState: () => set({ browserSessionImportState: null }),
    fetchDetectedBrowsers: async (...args) => (await loadActions()).fetchDetectedBrowsers(...args),
    importCookiesFromBrowser: async (...args) =>
      (await loadActions()).importCookiesFromBrowser(...args),
    clearBrowserProfileCookies: async (...args) =>
      (await loadActions()).clearBrowserProfileCookies(...args)
  }
}
