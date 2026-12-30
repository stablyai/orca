import { shell, type WebContents } from 'electron'
import { normalizeExternalBrowserUrl } from '../../../shared/browser/navigation/browser-url'
import {
  adoptFloatingDragRow,
  floatingDragRowOpenResponse,
  floatingDragRowSupported
} from '../ownership/floating-drag-row-window'
import { isRendererDocumentNavigation } from './renderer-document-navigation'
import { activityWindowOpenResponse, adoptActivityWindow } from '../activity-window'
import { ACTIVITY_WINDOW_FRAME_NAME } from '#shared/app-lifecycle/windows/activity-window-frame'

// Allow only Orca's plain support address (no query string, headers, or other recipients).
const ALLOWED_PRIVILEGED_MAILTO_URLS = new Set(['mailto:help@stably.ai'])

export function normalizePrivilegedExternalUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim()
  if (ALLOWED_PRIVILEGED_MAILTO_URLS.has(trimmed.toLowerCase())) {
    return trimmed
  }
  return normalizeExternalBrowserUrl(rawUrl)
}

/** Keep remote documents from inheriting an Orca window's privileged preload. */
export function installPrivilegedWindowNavigationPolicy(contents: WebContents): void {
  contents.setWindowOpenHandler((details) => {
    const floatingRow = floatingDragRowOpenResponse(contents, details)
    if (floatingRow) {
      return floatingRow
    }
    const activityWindow = activityWindowOpenResponse(contents, details)
    if (activityWindow) {
      return activityWindow
    }
    const { url } = details
    const externalUrl = normalizePrivilegedExternalUrl(url)
    if (externalUrl) {
      void shell.openExternal(externalUrl)
    }
    return { action: 'deny' }
  })

  // Every other open is denied above, so any created window is the Activity window or the floating row.
  contents.on('did-create-window', (window, { frameName }) => {
    if (frameName === ACTIVITY_WINDOW_FRAME_NAME) {
      adoptActivityWindow(contents, window)
    } else if (floatingDragRowSupported()) {
      adoptFloatingDragRow(contents, window, frameName)
    }
  })

  contents.on('will-navigate', (event, url) => {
    // Allow own-document reloads or lazy-chunk recovery silently fails without an unload-prevented signal.
    if (isRendererDocumentNavigation(contents.getURL(), url)) {
      return
    }
    const externalUrl = normalizePrivilegedExternalUrl(url)
    if (externalUrl) {
      void shell.openExternal(externalUrl)
    }
    event.preventDefault()
  })
}
