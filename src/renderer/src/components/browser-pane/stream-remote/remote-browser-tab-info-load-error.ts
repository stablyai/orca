import type { BrowserTabInfo } from '../../../../../shared/browser/runtime/runtime-browser-contracts'
import { isRelayedWslHostPage } from '@/runtime/web-session-tabs-sync/identity/paired-machine-pages'
import type { AppState } from '@/store/types'

/** A tab read's page state to write. A relayed WSL host answers no error for a page it doesn't render,
 *  so the rendering machine's frame alone sets that page's error; any other server's read sets it. */
export function remoteTabInfoPageState(
  state: Pick<AppState, 'remoteBrowserPageHandlesByPageId'>,
  pageId: string,
  tab: BrowserTabInfo
): Omit<BrowserTabInfo, 'loadError'> & Partial<Pick<BrowserTabInfo, 'loadError'>> {
  const { loadError = null, ...metadata } = tab
  return isRelayedWslHostPage(state, pageId) ? metadata : { ...metadata, loadError }
}
