import { create } from 'zustand'
import { toast } from 'sonner'
import {
  MAX_PINNED_WEBSITES,
  PINNED_WEBSITES_OWNER_ID,
  websitePageKey,
  type PinnedWebsite,
  type WebsitePageKey
} from '#shared/browser/pinned-websites'
import type { BrowserWorkspace } from '#shared/browser/workspaces/browser-workspace-types'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import { translate } from '@/i18n/i18n'
import { webviewRegistry } from '@/lib/browser/guest/webview-registry'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import { selectOpenPluginPage } from '@/store/open-plugin-page'
import { destroyWorkspaceWebviews } from '@/store/slices/browser/cleanup/browser-webview-cleanup'
import {
  buildBrowserPage,
  buildWorkspaceFromPage
} from '@/store/slices/browser/pages/browser-page-records'

const NO_WEBSITES: readonly PinnedWebsite[] = []

export const readPinnedWebsites = (): readonly PinnedWebsite[] =>
  useAppStore.getState().settings?.pinnedWebsites ?? NO_WEBSITES

const savePinnedWebsites = (pinnedWebsites: PinnedWebsite[]): Promise<void> =>
  appStoreActions.updateSettingsOrThrow({ pinnedWebsites })

// --- Each site's browser. It lives as long as the window: leaving the page only hides it. ---

const browserIdOf = (websiteId: string): string => `website-${websiteId}`

export const websiteIdOfBrowser = (browser: Pick<BrowserWorkspace, 'id'>): string =>
  browser.id.slice(browserIdOf('').length)

export const pageKeyOfWebsiteBrowser = (target: {
  browserWorkspaceId?: string
}): WebsitePageKey | null =>
  target.browserWorkspaceId
    ? websitePageKey(websiteIdOfBrowser({ id: target.browserWorkspaceId }))
    : null

const browserPageOf = (websiteId: string) =>
  useAppStore.getState().browserPagesByWorkspace[browserIdOf(websiteId)]?.[0]

export function ensureWebsiteBrowser(site: PinnedWebsite): void {
  const id = browserIdOf(site.id)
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

function closeWebsiteBrowser(websiteId: string): void {
  const id = browserIdOf(websiteId)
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

export function reloadWebsite(websiteId: string): void {
  const page = browserPageOf(websiteId)
  try {
    webviewRegistry.get(page?.id ?? '')?.reload()
  } catch {
    // A guest that is still attaching loads the page anyway.
  }
}

export function showPinnedAddress(site: PinnedWebsite): void {
  const page = browserPageOf(site.id)
  if (page) {
    appStoreActions.setBrowserPageUrl(page.id, site.url)
  }
}

// --- The saved list ---

export async function pinWebsite(site: Omit<PinnedWebsite, 'id'>): Promise<PinnedWebsite> {
  const sites = readPinnedWebsites()
  if (sites.length >= MAX_PINNED_WEBSITES) {
    throw new Error(
      translate('websites.limit', 'You can pin up to {{count}} websites.', {
        count: MAX_PINNED_WEBSITES
      })
    )
  }
  const pinned = { ...site, id: createNonSecureContextUuid() }
  await savePinnedWebsites([...sites, pinned])
  return pinned
}

export async function updatePinnedWebsite(
  websiteId: string,
  patch: Partial<Omit<PinnedWebsite, 'id'>>
): Promise<void> {
  const before = readPinnedWebsites().find((site) => site.id === websiteId)
  if (!before) {
    return
  }
  const after = { ...before, ...patch }
  await savePinnedWebsites(
    readPinnedWebsites().map((site) => (site.id === websiteId ? { ...site, ...patch } : site))
  )
  if (after.profileId !== before.profileId && browserPageOf(websiteId)) {
    appStoreActions.switchBrowserTabProfile(browserIdOf(websiteId), after.profileId)
  }
  // "Pin this page instead" saves the address already on screen.
  if (after.url !== before.url && browserPageOf(websiteId)?.url !== after.url) {
    showPinnedAddress(after)
  }
}

const reportSaveFailure = (error: unknown): void => {
  console.error('[websites] could not save:', error)
  toast.error(translate('websites.saveFailed', 'Couldn’t save your pinned websites. Try again.'))
}

/** A small change made outside the dialog, which reports its own failure. */
export function savePinnedWebsiteChange(
  websiteId: string,
  patch: Partial<Omit<PinnedWebsite, 'id'>>
): void {
  void updatePinnedWebsite(websiteId, patch).catch(reportSaveFailure)
}

/** No confirmation: Undo puts it back in its place, and logins stay in the browser. */
export async function unpinWebsite(websiteId: string): Promise<void> {
  const sites = readPinnedWebsites()
  const index = sites.findIndex((site) => site.id === websiteId)
  if (index === -1) {
    return
  }
  const site = sites[index]
  if (selectOpenPluginPage(useAppStore.getState())?.tabKey === websitePageKey(websiteId)) {
    appStoreActions.closePluginsPage()
  }
  try {
    await savePinnedWebsites(sites.filter((other) => other.id !== websiteId))
  } catch (error) {
    reportSaveFailure(error)
    return
  }
  closeWebsiteBrowser(websiteId)
  toast(translate('websites.unpinned', 'Unpinned {{name}}', { name: site.name }), {
    action: {
      label: translate('websites.undo', 'Undo'),
      onClick: () => {
        const next = [...readPinnedWebsites()]
        if (!next.some((other) => other.id === websiteId)) {
          next.splice(index, 0, site)
          void savePinnedWebsites(next).catch(reportSaveFailure)
        }
      }
    }
  })
}

// --- The one dialog that pins and edits ---

export type WebsiteDialogRequest = { kind: 'pin' } | { kind: 'edit'; websiteId: string }

type WebsiteDialogState = {
  open: boolean
  request: WebsiteDialogRequest
  /** A new value starts a fresh form; the last one stays while the dialog closes. */
  session: number
}

export const useWebsiteDialogStore = create<WebsiteDialogState>()(() => ({
  open: false,
  request: { kind: 'pin' },
  session: 0
}))

export function openWebsiteDialog(request: WebsiteDialogRequest): void {
  useWebsiteDialogStore.setState(({ session }) => ({ open: true, request, session: session + 1 }))
}

export const closeWebsiteDialog = (): void => useWebsiteDialogStore.setState({ open: false })
