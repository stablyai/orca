import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useCallback, useEffect, useState } from 'react'
import { translate } from '@/i18n/i18n'
import { isBrowserSignInImportRunning } from '../assemble-chrome/feedback/browser-sign-in-import-offer-state'
import type {
  BrowserPermissionDeniedEvent,
  BrowserPopupEvent
} from '../../../../../shared/browser/guest-lifecycle/browser-guest-events'
import { appStoreActions } from '@/store/actions'

export type BrowserResourceNotice =
  | { kind: 'text'; text: string }
  | {
      kind: 'cookies-imported'
      count: number
      /** Set when the page's sign-in suggestion imported one site and already reloaded. */
      fromSignIn?: { site: string; browserLabel: string }
    }
  | { kind: 'permission-denied'; event: BrowserPermissionDeniedEvent }
  | { kind: 'popup'; event: BrowserPopupEvent }

export function useBrowserPageResourceNotices(browserTabId: string): {
  resourceNotice: BrowserResourceNotice | null
  setResourceNotice: (notice: string | BrowserResourceNotice | null) => void
} {
  const [resourceNotice, setNotice] = useState<BrowserResourceNotice | null>(null)
  const setResourceNotice = useCallback(
    (notice: string | BrowserResourceNotice | null) =>
      setNotice(typeof notice === 'string' ? { kind: 'text', text: notice } : notice),
    []
  )
  const browserSessionImportState = useAppStoreKey('browserSessionImportState')
  const clearBrowserSessionImportState = appStoreActions.clearBrowserSessionImportState

  useEffect(() => {
    if (!browserSessionImportState) {
      return
    }
    if (isBrowserSignInImportRunning()) {
      clearBrowserSessionImportState()
      return
    }
    if (browserSessionImportState.status === 'success' && browserSessionImportState.summary) {
      setNotice({
        kind: 'cookies-imported',
        count: browserSessionImportState.summary.importedCookies
      })
      clearBrowserSessionImportState()
    } else if (browserSessionImportState.status === 'error' && browserSessionImportState.error) {
      setResourceNotice(
        translate('browser.cookieImport.notice.failed', 'Cookie import failed: {{reason}}', {
          reason: browserSessionImportState.error
        })
      )
      clearBrowserSessionImportState()
    }
  }, [browserSessionImportState, clearBrowserSessionImportState, setResourceNotice])

  useEffect(() => {
    if (!resourceNotice) {
      return
    }
    const timer = setTimeout(() => setNotice(null), 10_000)
    return () => clearTimeout(timer)
  }, [resourceNotice])

  useEffect(() => {
    return window.api.browser.onPermissionDenied((event) => {
      if (event.browserPageId !== browserTabId) {
        return
      }
      setNotice({ kind: 'permission-denied', event })
    })
  }, [browserTabId])

  useEffect(() => {
    return window.api.browser.onPopup((event) => {
      if (event.browserPageId !== browserTabId) {
        return
      }
      if (event.action !== 'opened-in-orca') {
        setNotice({ kind: 'popup', event })
      }
    })
  }, [browserTabId])

  return { resourceNotice, setResourceNotice }
}
