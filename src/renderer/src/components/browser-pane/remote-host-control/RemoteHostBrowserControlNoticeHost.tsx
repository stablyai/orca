import { useEffect } from 'react'
import { showRemoteHostBrowserControlNotice } from './remote-host-browser-control-notice'
/** Main sends the notice once per SSH host; this only shows it and relays the answer. */
export function RemoteHostBrowserControlNoticeHost(): null {
  useEffect(() => {
    const browser = window.api.browser
    const stop = browser.stopRemoteHostControl
    if (!stop) {
      return
    }
    return browser.onRemoteHostControlNotice?.((notice) =>
      showRemoteHostBrowserControlNotice(notice, { stop })
    )
  }, [])
  return null
}
