import { create } from 'zustand'
import { toast } from 'sonner'
import {
  MAX_PINNED_WEBSITES,
  normalizePinnedWebsites,
  pinnedWebsiteHost,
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

let lastChange: Promise<unknown> = Promise.resolve()

/** Every change saves the whole list, so each one waits its turn and starts from the list the last one left. */
function changePinnedWebsites(
  change: (sites: readonly PinnedWebsite[]) => readonly PinnedWebsite[]
): Promise<void> {
  const next = lastChange.then(() => {
    const sites = readPinnedWebsites()
    const changed = change(sites)
    return changed === sites
      ? undefined
      : appStoreActions.updateSettingsOrThrow({ pinnedWebsites: normalizePinnedWebsites(changed) })
  })
  lastChange = next.catch(() => {})
  return next
}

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

class PinnedWebsiteLimitError extends Error {}

export const pinnedWebsiteSaveFailure = (error: unknown): string =>
  error instanceof PinnedWebsiteLimitError
    ? translate('websites.limit', 'You can pin up to {{count}} websites. Unpin one first.', {
        count: MAX_PINNED_WEBSITES
      })
    : translate('websites.saveFailed', 'Couldn’t save your pinned websites. Try again.')

/** Checked against the list as it is at its turn, so a full list is reported rather than cut short. */
function insertPinnedWebsite(site: PinnedWebsite, index = MAX_PINNED_WEBSITES): Promise<void> {
  return changePinnedWebsites((sites) => {
    if (sites.some((other) => other.id === site.id)) {
      return sites
    }
    if (sites.length >= MAX_PINNED_WEBSITES) {
      throw new PinnedWebsiteLimitError()
    }
    return sites.toSpliced(index, 0, site)
  })
}

export async function pinWebsite(site: Omit<PinnedWebsite, 'id'>): Promise<PinnedWebsite> {
  const pinned = { ...site, id: createNonSecureContextUuid() }
  await insertPinnedWebsite(pinned)
  return pinned
}

type WebsitePatch = Partial<Omit<PinnedWebsite, 'id'>>

/** A function decides from the entry as it is at its turn; null leaves it alone. */
export async function updatePinnedWebsite(
  websiteId: string,
  patch: WebsitePatch | ((current: PinnedWebsite) => WebsitePatch | null)
): Promise<void> {
  let before: PinnedWebsite | undefined
  await changePinnedWebsites((sites) => {
    before = sites.find((site) => site.id === websiteId)
    if (!before) {
      return sites
    }
    const changes = typeof patch === 'function' ? patch(before) : patch
    return changes
      ? sites.map((site) => (site.id === websiteId ? { ...site, ...changes } : site))
      : sites
  })
  const after = readPinnedWebsites().find((site) => site.id === websiteId)
  if (!before || !after) {
    return
  }
  if (after.profileId !== before.profileId && websiteBrowserPage(websiteId)) {
    appStoreActions.switchBrowserTabProfile(websiteBrowserId(websiteId), after.profileId)
  }
  // "Pin this page instead" saves the address already on screen.
  const page = websiteBrowserPage(websiteId)
  if (page && after.url !== before.url && page.url !== after.url) {
    if (selectOpenPluginPage(useAppStore.getState())?.tabKey !== websitePageKey(websiteId)) {
      // Off screen, its page would come back as it was left. Opening the site loads the new address.
      closeWebsiteBrowser(websiteId)
      return
    }
    // The page keeps its icon until the new one loads, which would be saved as the new site's.
    if (pinnedWebsiteHost(after.url) !== pinnedWebsiteHost(page.url)) {
      appStoreActions.updateBrowserPageState(page.id, { faviconUrl: null })
    }
    showPinnedAddress(after)
  }
}

const reportSaveFailure = (error: unknown): void => {
  console.error('[websites] could not save:', error)
  toast.error(pinnedWebsiteSaveFailure(error))
}

/** A small change made outside the dialog, which reports its own failure. */
export function savePinnedWebsiteChange(
  websiteId: string,
  patch: Parameters<typeof updatePinnedWebsite>[1]
): void {
  void updatePinnedWebsite(websiteId, patch).catch(reportSaveFailure)
}

/** A name and icon that arrived after pinning. They never replace a name or address changed since. */
export function savePinnedWebsiteIdentity(
  pinned: PinnedWebsite,
  identity: { name: string | null; iconUrl: string | null },
  mayRename = true
): void {
  savePinnedWebsiteChange(pinned.id, (current) => {
    if (current.url !== pinned.url) {
      return null
    }
    const name = mayRename && current.name === pinned.name ? identity.name : null
    const iconUrl = current.iconUrl === null ? identity.iconUrl : null
    return name || iconUrl ? { ...(name ? { name } : {}), ...(iconUrl ? { iconUrl } : {}) } : null
  })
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
    await changePinnedWebsites((current) => current.filter((other) => other.id !== websiteId))
  } catch (error) {
    reportSaveFailure(error)
    return
  }
  closeWebsiteBrowser(websiteId)
  toast(translate('websites.unpinned', 'Unpinned {{name}}', { name: site.name }), {
    action: {
      label: translate('websites.undo', 'Undo'),
      onClick: () => {
        void insertPinnedWebsite(site, index).catch(reportSaveFailure)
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

/** With a session, closes only the dialog that began it. Returns whether that one was still open. */
export function closeWebsiteDialog(session?: number): boolean {
  const current = useWebsiteDialogStore.getState()
  if (session !== undefined && (!current.open || current.session !== session)) {
    return false
  }
  useWebsiteDialogStore.setState({ open: false })
  return true
}
