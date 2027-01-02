import { create } from 'zustand'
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
import { omitRecordKeys } from './slices/worktrees/teardown/record-key-omission'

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
    const { [id]: closedPages, ...browserPagesByWorkspace } = state.browserPagesByWorkspace
    const browserAudioMutedTabIds = omitRecordKeys(state.browserAudioMutedTabIds, [id])
    const browserAudiblePageIds = omitRecordKeys(
      state.browserAudiblePageIds,
      closedPages?.map((page) => page.id) ?? []
    )
    return {
      browserTabsByWorktree: {
        ...state.browserTabsByWorktree,
        [PINNED_WEBSITES_OWNER_ID]: (
          state.browserTabsByWorktree[PINNED_WEBSITES_OWNER_ID] ?? []
        ).filter((browser) => browser.id !== id)
      },
      browserPagesByWorkspace,
      ...(browserAudioMutedTabIds !== state.browserAudioMutedTabIds
        ? { browserAudioMutedTabIds }
        : {}),
      ...(browserAudiblePageIds !== state.browserAudiblePageIds ? { browserAudiblePageIds } : {})
    }
  })
}

export type PendingWebsiteUnpin = {
  site: PinnedWebsite
  token: number
  restoring: boolean
  mutedForUnpin: boolean
}

const EMPTY_PENDING_UNPINS: Record<string, PendingWebsiteUnpin> = {}

export const usePendingWebsiteUnpinsStore = create<{
  byWebsiteId: Record<string, PendingWebsiteUnpin>
}>()(() => ({ byWebsiteId: EMPTY_PENDING_UNPINS }))

let nextPendingUnpinToken = 0

export function stagePendingWebsiteUnpin(
  site: PinnedWebsite,
  mutedForUnpin: boolean
): PendingWebsiteUnpin {
  const prior = usePendingWebsiteUnpinsStore.getState().byWebsiteId[site.id]
  const entry: PendingWebsiteUnpin = {
    site,
    token: ++nextPendingUnpinToken,
    restoring: false,
    mutedForUnpin: mutedForUnpin || prior?.mutedForUnpin === true
  }
  usePendingWebsiteUnpinsStore.setState((state) => ({
    byWebsiteId: { ...state.byWebsiteId, [site.id]: entry }
  }))
  return entry
}

export function setPendingWebsiteUnpinRestoring(
  websiteId: string,
  token: number,
  restoring: boolean
): boolean {
  const current = usePendingWebsiteUnpinsStore.getState().byWebsiteId[websiteId]
  if (!current || current.token !== token || current.restoring === restoring) {
    return false
  }
  usePendingWebsiteUnpinsStore.setState((state) => ({
    byWebsiteId: { ...state.byWebsiteId, [websiteId]: { ...current, restoring } }
  }))
  return true
}

export function clearPendingWebsiteUnpin(websiteId: string, token: number): void {
  if (usePendingWebsiteUnpinsStore.getState().byWebsiteId[websiteId]?.token !== token) {
    return
  }
  usePendingWebsiteUnpinsStore.setState((state) => {
    const { [websiteId]: _removed, ...rest } = state.byWebsiteId
    void _removed
    return { byWebsiteId: Object.keys(rest).length === 0 ? EMPTY_PENDING_UNPINS : rest }
  })
}

export function finalizePendingWebsiteUnpin(websiteId: string, token: number): void {
  const hold = usePendingWebsiteUnpinsStore.getState().byWebsiteId[websiteId]
  if (!hold || hold.token !== token || hold.restoring) {
    return
  }
  clearPendingWebsiteUnpin(websiteId, token)
  const restored =
    useAppStore.getState().settings?.pinnedWebsites?.some((site) => site.id === websiteId) === true
  if (restored) {
    if (hold.mutedForUnpin) {
      useAppStore.getState().setBrowserTabAudioMuted(websiteBrowserId(websiteId), false)
    }
    return
  }
  closeWebsiteBrowser(websiteId)
}
