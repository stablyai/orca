import { create } from 'zustand'
import { toast } from 'sonner'
import {
  MAX_PINNED_WEBSITES,
  websitePageKey,
  type PinnedWebsite
} from '#shared/browser/pinned-websites'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import { translate } from '@/i18n/i18n'
import { webviewRegistry } from '@/lib/browser/guest/webview-registry'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import { selectOpenPluginPage } from '@/store/open-plugin-page'
import {
  closeWebsiteBrowser,
  websiteBrowserId,
  websiteBrowserPage
} from '@/store/pinned-website-browsers'

const NO_WEBSITES: readonly PinnedWebsite[] = []

export const readPinnedWebsites = (): readonly PinnedWebsite[] =>
  useAppStore.getState().settings?.pinnedWebsites ?? NO_WEBSITES

const savePinnedWebsites = (pinnedWebsites: PinnedWebsite[]): Promise<void> =>
  appStoreActions.updateSettingsOrThrow({ pinnedWebsites })

export function reloadWebsite(websiteId: string): void {
  const page = websiteBrowserPage(websiteId)
  try {
    webviewRegistry.get(page?.id ?? '')?.reload()
  } catch {
    // A guest that is still attaching loads the page anyway.
  }
}

export function showPinnedAddress(site: PinnedWebsite): void {
  const page = websiteBrowserPage(site.id)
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
  if (after.profileId !== before.profileId && websiteBrowserPage(websiteId)) {
    appStoreActions.switchBrowserTabProfile(websiteBrowserId(websiteId), after.profileId)
  }
  // "Pin this page instead" saves the address already on screen.
  if (after.url !== before.url && websiteBrowserPage(websiteId)?.url !== after.url) {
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
