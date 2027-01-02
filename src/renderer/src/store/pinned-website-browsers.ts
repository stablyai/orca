import { PINNED_WEBSITES_OWNER_ID, websitePageKey } from '#shared/browser/pinned-websites'
import type { PinnedWebsite, WebsitePageKey } from '#shared/browser/pinned-websites'
import type {
  BrowserPage,
  BrowserWorkspace
} from '#shared/browser/workspaces/browser-workspace-types'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import { useAppStore } from './index'
import type { AppState } from './types'
import { destroyWorkspaceWebviews } from './slices/browser/cleanup/browser-webview-cleanup'
import {
  buildBrowserPage,
  buildWorkspaceFromPage
} from './slices/browser/pages/browser-page-records'
import { hasCompleteBrowserProfilesForHost } from './slices/browser/hosts/browser-host-state'

// Each pinned website's browser lives as long as the window: leaving the page only hides it. It is a browser record
// with no tab and no workspace, so it is not part of any workspace's layout.

export const websiteBrowserId = (websiteId: string): string => `website-${websiteId}`

export const websiteIdOfBrowser = (browser: Pick<BrowserWorkspace, 'id'>): string =>
  browser.id.slice(websiteBrowserId('').length)

export const pageKeyOfWebsiteBrowser = (target: {
  browserWorkspaceId?: string
}): WebsitePageKey | null =>
  target.browserWorkspaceId
    ? websitePageKey(websiteIdOfBrowser({ id: target.browserWorkspaceId }))
    : null

export const websiteBrowserPage = (websiteId: string): BrowserPage | undefined =>
  useAppStore.getState().browserPagesByWorkspace[websiteBrowserId(websiteId)]?.[0]

const hasLoadedLocalProfiles = (
  state: Pick<AppState, 'browserSessionProfilesByHostId' | 'browserSessionProfilesCompleteByHostId'>
): boolean => hasCompleteBrowserProfilesForHost(state, LOCAL_EXECUTION_HOST_ID)

/** A new pin keeps the logins of a personal default profile, never a repo/workspace-owned or removed one. */
export function resolveProfileIdForNewWebsite(
  state: {
    settings: Pick<NonNullable<AppState['settings']>, 'browserDefaultProfileIdByHostId'> | null
    browserSessionProfilesByHostId: AppState['browserSessionProfilesByHostId']
    browserSessionProfilesCompleteByHostId: AppState['browserSessionProfilesCompleteByHostId']
  },
  options?: { requireLoaded?: boolean }
): string | null {
  const rawDefault = state.settings?.browserDefaultProfileIdByHostId?.[LOCAL_EXECUTION_HOST_ID]
  const defaultProfileId = typeof rawDefault === 'string' ? rawDefault : null
  if (!defaultProfileId || defaultProfileId === 'default') {
    return null
  }
  const localProfiles = state.browserSessionProfilesByHostId[LOCAL_EXECUTION_HOST_ID]
  const profile = localProfiles?.find((candidate) => candidate.id === defaultProfileId)
  if (profile?.owner) {
    return null
  }
  const loaded = hasLoadedLocalProfiles(state)
  // A real listing always includes Default; avoid dropping a valid profile when only an adopted managed profile is cached.
  if (!profile && (loaded || options?.requireLoaded)) {
    return null
  }
  return defaultProfileId
}

/** Loads the local profile list before persisting an inferred default, falling back to Default if unverifiable. */
export async function resolveVerifiedProfileIdForNewWebsite(): Promise<string | null> {
  if (!hasLoadedLocalProfiles(useAppStore.getState())) {
    await useAppStore.getState().fetchBrowserSessionProfiles(LOCAL_EXECUTION_HOST_ID)
  }
  return resolveProfileIdForNewWebsite(useAppStore.getState(), { requireLoaded: true })
}

export function ensureWebsiteBrowser(site: PinnedWebsite): void {
  const id = websiteBrowserId(site.id)
  useAppStore.setState((state) => {
    const browsers = state.browserTabsByWorktree[PINNED_WEBSITES_OWNER_ID] ?? []
    if (browsers.some((browser) => browser.id === id)) {
      return state
    }
    // Null keeps it on this computer, whichever server the window works on.
    const page = buildBrowserPage(
      id,
      PINNED_WEBSITES_OWNER_ID,
      site.url,
      site.name,
      null,
      createNonSecureContextUuid()
    )
    const browser = buildWorkspaceFromPage(
      id,
      PINNED_WEBSITES_OWNER_ID,
      page,
      [page.id],
      site.profileId
    )
    return {
      browserTabsByWorktree: {
        ...state.browserTabsByWorktree,
        [PINNED_WEBSITES_OWNER_ID]: [...browsers, browser]
      },
      browserPagesByWorkspace: { ...state.browserPagesByWorkspace, [id]: [page] }
    }
  })
}

export function closeWebsiteBrowser(websiteId: string): void {
  const id = websiteBrowserId(websiteId)
  destroyWorkspaceWebviews(useAppStore.getState().browserPagesByWorkspace, id)
  useAppStore.setState((state) => {
    const { [id]: _closed, ...browserPagesByWorkspace } = state.browserPagesByWorkspace
    void _closed
    return {
      browserTabsByWorktree: {
        ...state.browserTabsByWorktree,
        [PINNED_WEBSITES_OWNER_ID]: (
          state.browserTabsByWorktree[PINNED_WEBSITES_OWNER_ID] ?? []
        ).filter((browser) => browser.id !== id)
      },
      browserPagesByWorkspace
    }
  })
}
