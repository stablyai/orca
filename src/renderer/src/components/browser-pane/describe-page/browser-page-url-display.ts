import { issueBrowserGuestNavigation } from '@/lib/browser/guest/browser-guest-metadata-cache'
import { BROWSER_GUEST_RECOVERY_ERROR_CODE } from '@/lib/browser/guest/browser-page-guest-recovery'
import type { BrowserPage as BrowserPageState } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import {
  normalizeBrowserNavigationUrl,
  normalizeExternalBrowserUrl,
  redactKagiSessionToken,
  resolveRemoteFailureExternalUrl
} from '../../../../../shared/browser/navigation/browser-url'
import { normalizeExternalLocalBrowserFileUrl } from '#shared/shell/opening/local-browser-file-url'
import { isBlankBrowserUrl } from '@/lib/browser/palette/browser-palette-search'
import { forwardedUrlForRemoteUrl } from '@/lib/workspace-ports/workspace-port-urls'
import type { PortForwardEntry } from '../../../../../shared/remote-runtime/ssh/ssh-types'
import { setWebviewAddress } from '../navigate/set-webview-address'
import { browserFileUrlToAbsolutePath } from './browser-artifact-upload'
import type { BrowserTabPageState } from './browser-page-types'

/** A blank tab shows an empty bar, so typing never merges into placeholder text. */
export function toDisplayUrl(url: string): string {
  return isBlankBrowserUrl(url) ? '' : redactKagiSessionToken(url)
}

/** A page that failed to load never commits its address; the one it tried is in the failure. */
export function getBrowserPageAddress(page: Pick<BrowserPageState, 'url' | 'loadError'>): string {
  // A crashed guest's error keeps the address from before the crash, also after the next navigation.
  // Code 0 is Orca's own refusal of typed text: nothing was loaded, so the page's address still holds.
  return page.loadError &&
    page.loadError.code !== 0 &&
    page.loadError.code !== BROWSER_GUEST_RECOVERY_ERROR_CODE
    ? page.loadError.validatedUrl
    : page.url
}

export { getBrowserDisplayTitle } from '../../../../../shared/browser/browser-display-title'

export function isChromiumErrorPage(url: string): boolean {
  return url.startsWith('chrome-error://')
}

export function getNotebookPathFromBrowserUrl(url: string): string | null {
  const filePath = browserFileUrlToAbsolutePath(url)
  return filePath?.toLowerCase().endsWith('.ipynb') ? filePath : null
}

export function getOpenableExternalUrl(currentUrl: string): string | null {
  return normalizeExternalBrowserUrl(redactKagiSessionToken(currentUrl))
}

export function getOpenableLocalBrowserFileUrl(currentUrl: string): string | null {
  return normalizeExternalLocalBrowserFileUrl(currentUrl)
}

/** For a page that browses through a remote host, whose loopback this desktop's browser cannot reach. */
export function getRemoteRoutedOpenableExternalUrl(currentUrl: string): string | null {
  return resolveRemoteFailureExternalUrl(redactKagiSessionToken(currentUrl))
}

/** For a page that browses through an SSH host, whose loopback this desktop reaches only through that port's forward. */
export function getSshRoutedOpenableExternalUrl(
  currentUrl: string,
  forwards: readonly PortForwardEntry[]
): string | null {
  const url = redactKagiSessionToken(currentUrl)
  // A public URL opens as is; only the SSH host's loopback needs its forward.
  const publicUrl = resolveRemoteFailureExternalUrl(url)
  if (publicUrl) {
    return publicUrl
  }
  const forwarded = forwardedUrlForRemoteUrl(url, forwards)
  return forwarded ? normalizeExternalBrowserUrl(forwarded) : null
}

export function createBrowserPageExternalOpeners(
  sshRouted: boolean,
  sshPortForwards: readonly PortForwardEntry[],
  openExternalUrl: (url: string) => void,
  openLocalFileUrl?: (url: string) => void
): {
  sshRoutedExternalUrl: ((url: string) => string | null) | undefined
  contextMenuExternalUrl: ((url: string) => string | null) | undefined
  openContextMenuExternal: ((url: string) => void) | undefined
  resolveOpenExternal: (url: string) => (() => void) | null
} {
  const sshRoutedExternalUrl = sshRouted
    ? (url: string) => getSshRoutedOpenableExternalUrl(url, sshPortForwards)
    : undefined
  const resolveOpenExternal = (url: string): (() => void) | null => {
    const resolved = (sshRoutedExternalUrl ?? getOpenableExternalUrl)(url)
    if (resolved) {
      return () => openExternalUrl(resolved)
    }
    if (!sshRouted && openLocalFileUrl) {
      const localFileUrl = getOpenableLocalBrowserFileUrl(url)
      if (localFileUrl) {
        return () => openLocalFileUrl(localFileUrl)
      }
    }
    return null
  }
  const contextMenuExternalUrl = sshRoutedExternalUrl
    ? sshRoutedExternalUrl
    : openLocalFileUrl
      ? (url: string) => getOpenableExternalUrl(url) ?? getOpenableLocalBrowserFileUrl(url)
      : undefined
  const openContextMenuExternal = sshRouted
    ? openExternalUrl
    : openLocalFileUrl
      ? (url: string) => {
          const httpUrl = getOpenableExternalUrl(url)
          if (httpUrl) {
            openExternalUrl(httpUrl)
            return
          }
          const localFileUrl = getOpenableLocalBrowserFileUrl(url)
          if (localFileUrl) {
            openLocalFileUrl(localFileUrl)
          }
        }
      : undefined
  return {
    sshRoutedExternalUrl,
    contextMenuExternalUrl,
    openContextMenuExternal,
    resolveOpenExternal
  }
}

export function resolveBrowserTabExternalOpen({
  liveUrl,
  serverHosted,
  sshRouted,
  clientHosted,
  sshPortForwards,
  openExternalUrl,
  openSshRoutedUrl,
  openLocalFileUrl
}: {
  liveUrl: string
  serverHosted: boolean
  sshRouted: boolean
  clientHosted: boolean
  sshPortForwards: readonly PortForwardEntry[]
  openExternalUrl: (url: string) => void
  openSshRoutedUrl: (url: string, forwards: readonly PortForwardEntry[]) => void
  openLocalFileUrl?: (url: string) => void
}): (() => void) | null {
  if (serverHosted) {
    const url = getRemoteRoutedOpenableExternalUrl(liveUrl)
    return url ? () => openExternalUrl(url) : null
  }
  if (sshRouted) {
    const url = getSshRoutedOpenableExternalUrl(liveUrl, sshPortForwards)
    return url ? () => openSshRoutedUrl(url, sshPortForwards) : null
  }
  const { resolveOpenExternal } = createBrowserPageExternalOpeners(
    false,
    [],
    openExternalUrl,
    clientHosted ? undefined : openLocalFileUrl
  )
  return resolveOpenExternal(liveUrl)
}

export function retryBrowserTabLoad(
  webview: Electron.WebviewTag | null,
  browserTab: BrowserPageState,
  onUpdatePageState: (tabId: string, updates: BrowserTabPageState) => void
): void {
  if (!webview) {
    return
  }

  const retryUrl = normalizeBrowserNavigationUrl(
    browserTab.loadError?.validatedUrl ?? browserTab.url
  )
  if (!retryUrl) {
    return
  }

  // Why: after chrome-error://, reload() only refreshes the error page — force navigation back to the attempted URL; keep the failure visible until success.
  onUpdatePageState(browserTab.id, {
    loading: true,
    title: retryUrl
  })
  issueBrowserGuestNavigation(webview, () => setWebviewAddress(webview, retryUrl))
}
