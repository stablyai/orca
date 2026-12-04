import { BROWSER_CLIENT_HOST_PAGE_INVENTORY_URL_MAX_LENGTH } from '../../../../shared/browser/client-hosting/browser-client-host-protocol'
import { normalizeBrowserNavigationUrl } from '../../../../shared/browser/navigation/browser-url'
import { browserGuestShowsFormPost } from '../../guest-lifecycle/browser-guest-freeing'
import { protectBrowserGuestUnload } from '../../guest-lifecycle/manager/registration/browser-guest-discard-protection'
import { attemptBrowserGuestUnload } from '../../guest-lifecycle/navigation/browser-guest-unload-policy'
import type { BrowserClientPageMemorySaverHost } from './browser-client-page-freed-operations'
import { commitFreedLivePage } from './browser-client-page-freed-operations'
import type { FreedPage } from './browser-client-page-freed-record'
import type { BrowserClientRetainedPage } from './browser-client-page-retained-state'
import { awaitWithSignal } from './browser-client-page-freed-record'

export type ClientPageUnloadProbe = {
  promise: Promise<void>
  abort: () => void
}

export async function waitClientPageUnloadProbe(
  probing: ReadonlyMap<string, ClientPageUnloadProbe>,
  browserPageId: string,
  signal?: AbortSignal
): Promise<void> {
  const probe = probing.get(browserPageId)
  if (probe) {
    await (signal ? awaitWithSignal(probe.promise, signal) : probe.promise)
  }
}

export async function abortClientPageUnloadProbe(
  probing: ReadonlyMap<string, ClientPageUnloadProbe>,
  browserPageId: string
): Promise<void> {
  const probe = probing.get(browserPageId)
  if (probe) {
    probe.abort()
    await probe.promise
  }
}

export function abortAllClientPageUnloadProbes(
  probing: ReadonlyMap<string, ClientPageUnloadProbe>
): Promise<void>[] {
  return [...probing.values()].map((probe) => {
    probe.abort()
    return probe.promise
  })
}

export async function probeAndFreeBrowserClientPage(input: {
  browserPageId: string
  page: BrowserClientRetainedPage
  guest: Electron.WebContents
  host: BrowserClientPageMemorySaverHost
  freedPages: Map<string, FreedPage>
  probing: Map<string, ClientPageUnloadProbe>
  lifetimeSignal: AbortSignal
  canClose: () => boolean
}): Promise<boolean> {
  const { browserPageId, page, guest, host } = input
  const currentUrl = guest.getURL()
  const normalizedUrl = currentUrl ? normalizeBrowserNavigationUrl(currentUrl) : null
  if (
    browserGuestShowsFormPost(guest) ||
    !normalizedUrl ||
    normalizedUrl.startsWith('file:') ||
    currentUrl.length > BROWSER_CLIENT_HOST_PAGE_INVENTORY_URL_MAX_LENGTH
  ) {
    return false
  }
  const abortController = new AbortController()
  let committed = false
  let resolveProbe!: () => void
  const probeDone = new Promise<void>((resolve) => {
    resolveProbe = resolve
  })
  const probeEntry: ClientPageUnloadProbe = {
    promise: probeDone,
    abort: () => abortController.abort()
  }
  input.probing.set(browserPageId, probeEntry)
  try {
    const outcome = await attemptBrowserGuestUnload(guest, {
      signal: abortController.signal,
      canClose: input.canClose,
      onDestroyed: () => {
        if (host.pages.get(browserPageId) !== page || input.lifetimeSignal.aborted) {
          return
        }
        committed = commitFreedLivePage({
          browserPageId,
          page,
          guest,
          currentUrl,
          pages: host.pages,
          freedPages: input.freedPages,
          failedPages: host.failedPages,
          dependencies: host.dependencies,
          cleanupPage: (target) => host.cleanupPage(target)
        })
      }
    })
    if (outcome === 'prevented') {
      protectBrowserGuestUnload(guest)
      return false
    }
    return outcome === 'destroyed' && committed
  } finally {
    if (input.probing.get(browserPageId) === probeEntry) {
      input.probing.delete(browserPageId)
    }
    resolveProbe()
  }
}
