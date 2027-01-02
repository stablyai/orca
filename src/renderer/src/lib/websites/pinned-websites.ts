import { create } from 'zustand'
import { toast } from 'sonner'
import {
  MAX_PINNED_WEBSITES,
  isSamePinnedWebsiteDocument,
  normalizePinnedWebsites,
  pinnedWebsiteHost,
  websitePageKey,
  type PinnedWebsite
} from '#shared/browser/pinned-websites'
import type { BrowserPage } from '#shared/browser/workspaces/browser-workspace-types'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import { translate } from '@/i18n/i18n'
import { cachedBrowserGuestMetadata } from '@/lib/browser/guest/browser-guest-metadata-cache'
import { failedBrowserPageAttachments } from '@/lib/browser/guest/browser-page-deferred-attach'
import { webviewRegistry } from '@/lib/browser/guest/webview-registry'
import {
  getLiveBrowserUrl,
  requestParkedBrowserPageNavigation
} from '@/lib/browser/navigation/live-browser-url-registry'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import { selectOpenPluginPage } from '@/store/open-plugin-page'
import {
  clearPendingWebsiteUnpin,
  closeWebsiteBrowser,
  finalizePendingWebsiteUnpin,
  setPendingWebsiteUnpinRestoring,
  stagePendingWebsiteUnpin,
  websiteBrowserId,
  websiteBrowserPage,
  type PendingWebsiteUnpin
} from '@/store/pinned-website-browsers'
import { savableWebsiteIcon } from './pinned-website-identity'
import { openWebsitePage } from './website-page-access'

const NO_WEBSITES: readonly PinnedWebsite[] = []
const UNPIN_OPEN_PAGE_UNDO_MS = 10_000

export const readPinnedWebsites = (): readonly PinnedWebsite[] =>
  useAppStore.getState().settings?.pinnedWebsites ?? NO_WEBSITES

let lastChange: Promise<unknown> = Promise.resolve()

/** Every change saves the whole list, so each one waits its turn and starts from the list the last one left. */
function changePinnedWebsites(
  change: (sites: readonly PinnedWebsite[]) => readonly PinnedWebsite[],
  requireId?: string
): Promise<void> {
  const next = lastChange.then(() => {
    const sites = readPinnedWebsites()
    const changed = change(sites)
    if (changed === sites) {
      return undefined
    }
    const normalized = normalizePinnedWebsites(changed)
    if (requireId && !normalized.some((site) => site.id === requireId)) {
      throw new Error('Pinned website could not be saved')
    }
    return appStoreActions.updateSettingsOrThrow({ pinnedWebsites: normalized })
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
  }, site.id)
}

export async function pinWebsite(site: Omit<PinnedWebsite, 'id'>): Promise<PinnedWebsite> {
  const pinned = { ...site, id: createNonSecureContextUuid() }
  await insertPinnedWebsite(pinned)
  return pinned
}

type WebsitePatch = Partial<Omit<PinnedWebsite, 'id'>>

function isParkedWebviewUnsettledAttach(pageId: string, webview: Electron.WebviewTag): boolean {
  return (
    Boolean(webview.dataset.orcaAttachMarker) ||
    Boolean(webview.dataset.orcaAttachWaiting) ||
    Boolean(webview.dataset.orcaAttachPending) ||
    failedBrowserPageAttachments.get(pageId)?.partition === webview.getAttribute('partition')
  )
}

function canNavigateParkedWebsiteInPlace(page: BrowserPage, nextUrl: string): boolean {
  const webview = webviewRegistry.get(page.id)
  if (webview && isParkedWebviewUnsettledAttach(page.id, webview)) {
    return false
  }
  const metadata = webview ? cachedBrowserGuestMetadata(webview) : undefined
  if (
    page.loadError ||
    metadata?.errorPage ||
    metadata?.loadError ||
    metadata?.hasCertificateFailure
  ) {
    return false
  }
  const currentUrl = metadata?.url || getLiveBrowserUrl(page.id) || page.url
  return isSamePinnedWebsiteDocument(currentUrl, nextUrl)
}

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
    if (!changes) {
      return sites
    }
    const nextChanges =
      changes.url !== undefined &&
      !('iconUrl' in changes) &&
      pinnedWebsiteHost(changes.url) !== pinnedWebsiteHost(before.url)
        ? { iconUrl: null, ...changes }
        : changes
    return sites.map((site) => (site.id === websiteId ? { ...site, ...nextChanges } : site))
  }, websiteId)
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
      if (!canNavigateParkedWebsiteInPlace(page, after.url)) {
        // Off screen, a different document closes the parked page so opening the site loads the new address.
        closeWebsiteBrowser(websiteId)
        return
      }
      if (webviewRegistry.has(page.id)) {
        requestParkedBrowserPageNavigation(page.id, after.url)
      }
      showPinnedAddress(after)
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

/** Updates a pin to the page already open in its browser, adopting the live favicon in one save. */
export async function pinCurrentWebsitePage(
  site: PinnedWebsite,
  currentUrl: string
): Promise<void> {
  const page = websiteBrowserPage(site.id)
  const initialPageUrl = page?.url ?? null
  const nextIconUrl = await savableWebsiteIcon(page?.faviconUrl ?? null)
  if (initialPageUrl !== null && websiteBrowserPage(site.id)?.url !== initialPageUrl) {
    return
  }
  savePinnedWebsiteChange(site.id, (current) => ({
    url: currentUrl,
    ...(nextIconUrl !== null || pinnedWebsiteHost(currentUrl) !== pinnedWebsiteHost(current.url)
      ? { iconUrl: nextIconUrl }
      : {})
  }))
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

function showUnpinnedOpenPageToast(
  site: PinnedWebsite,
  index: number,
  hold: PendingWebsiteUnpin,
  wasActive: boolean
): void {
  let toastClosed = false
  const settle = (): void => {
    toastClosed = true
    finalizePendingWebsiteUnpin(site.id, hold.token)
  }
  const toastId = toast(translate('websites.unpinned', 'Unpinned {{name}}', { name: site.name }), {
    duration: UNPIN_OPEN_PAGE_UNDO_MS,
    description: translate(
      'websites.unpinnedClosing',
      'Its pinned page closes when this message does.'
    ),
    onAutoClose: settle,
    onDismiss: settle,
    action: {
      label: translate('websites.undo', 'Undo'),
      onClick: (event) => {
        event.preventDefault()
        if (!setPendingWebsiteUnpinRestoring(site.id, hold.token, true)) {
          return
        }
        void insertPinnedWebsite(site, index).then(
          () => {
            if (hold.mutedForUnpin) {
              appStoreActions.setBrowserTabAudioMuted(websiteBrowserId(site.id), false)
            }
            clearPendingWebsiteUnpin(site.id, hold.token)
            toast.dismiss(toastId)
            if (wasActive) {
              void openWebsitePage(site.id)
            }
          },
          (error) => {
            reportSaveFailure(error)
            setPendingWebsiteUnpinRestoring(site.id, hold.token, false)
            if (toastClosed) {
              finalizePendingWebsiteUnpin(site.id, hold.token)
            }
          }
        )
      }
    }
  })
}

/** No confirmation: Undo puts it back in its place, and logins stay in the browser. */
export async function unpinWebsite(websiteId: string): Promise<void> {
  const closeActivePage = (): boolean => {
    if (selectOpenPluginPage(useAppStore.getState())?.tabKey !== websitePageKey(websiteId)) {
      return false
    }
    appStoreActions.closePluginsPage()
    return true
  }
  let wasActive = closeActivePage()
  const removed: { site?: PinnedWebsite; index: number; hold?: PendingWebsiteUnpin } = { index: -1 }
  try {
    await changePinnedWebsites((current) => {
      const index = current.findIndex((other) => other.id === websiteId)
      if (index === -1) {
        return current
      }
      removed.site = current[index]
      removed.index = index
      if (websiteBrowserPage(websiteId)) {
        const browserId = websiteBrowserId(websiteId)
        const mutedForUnpin = !useAppStore.getState().browserAudioMutedTabIds[browserId]
        removed.hold = stagePendingWebsiteUnpin(removed.site, mutedForUnpin)
        if (mutedForUnpin) {
          appStoreActions.setBrowserTabAudioMuted(browserId, true)
        }
      }
      return current.filter((other) => other.id !== websiteId)
    })
  } catch (error) {
    if (removed.hold) {
      clearPendingWebsiteUnpin(websiteId, removed.hold.token)
      if (removed.hold.mutedForUnpin) {
        appStoreActions.setBrowserTabAudioMuted(websiteBrowserId(websiteId), false)
      }
    }
    reportSaveFailure(error)
    return
  }
  const { site, index, hold } = removed
  if (!site) {
    return
  }
  if (closeActivePage()) {
    wasActive = true
  }
  if (hold) {
    showUnpinnedOpenPageToast(site, index, hold, wasActive)
    return
  }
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
