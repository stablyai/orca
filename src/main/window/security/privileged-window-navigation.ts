import { shell, type WebContents } from 'electron'
import { normalizeExternalBrowserUrl } from '../../../shared/browser/navigation/browser-url'
import { openExternalUrl } from '../../external-browsers/open-external-url'
import { parseHttpUrl } from '../../../shared/shell/opening/external-browser-types'
import { isRendererDocumentNavigation } from './renderer-document-navigation'

// Allow only Orca's plain support address (no query string, headers, or other recipients).
const ALLOWED_PRIVILEGED_MAILTO_URLS = new Set(['mailto:help@stably.ai'])

export function normalizePrivilegedExternalUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim()
  if (ALLOWED_PRIVILEGED_MAILTO_URLS.has(trimmed.toLowerCase())) {
    return trimmed
  }
  return normalizeExternalBrowserUrl(rawUrl)
}

// Web links follow the configured browser; the support mailto stays with the OS handler.
function openPrivilegedExternalUrl(externalUrl: string): void {
  void (parseHttpUrl(externalUrl) ? openExternalUrl(externalUrl) : shell.openExternal(externalUrl))
}

/** Keep remote documents from inheriting an Orca window's privileged preload. */
export function installPrivilegedWindowNavigationPolicy(contents: WebContents): void {
  contents.setWindowOpenHandler(({ url }) => {
    const externalUrl = normalizePrivilegedExternalUrl(url)
    if (externalUrl) {
      openPrivilegedExternalUrl(externalUrl)
    }
    return { action: 'deny' }
  })

  contents.on('will-navigate', (event, url) => {
    // Allow own-document reloads or lazy-chunk recovery silently fails without an unload-prevented signal.
    if (isRendererDocumentNavigation(contents.getURL(), url)) {
      return
    }
    const externalUrl = normalizePrivilegedExternalUrl(url)
    if (externalUrl) {
      openPrivilegedExternalUrl(externalUrl)
    }
    event.preventDefault()
  })
}
