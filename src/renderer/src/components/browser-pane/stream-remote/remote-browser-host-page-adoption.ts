// Switch point: a frame-drawn host tab has no stored handle, but its row id is the host's page id.

import type { BrowserTabInfo } from '../../../../../shared/browser/runtime/runtime-browser-contracts'
import { isRemoteBrowserPageMissingError } from './remote-browser-stream-errors'
import type { RemoteBrowserPageSessionDeps } from './remote-browser-page-session'
import type { RemoteBrowserOperationToken } from './remote-browser-stream-tokens'

/** The row's own id when the host runs that page; undefined when the host has none, so create. */
export async function adoptHostPage(
  deps: Pick<RemoteBrowserPageSessionDeps, 'tokens' | 'frameDrawnServerTab' | 'writeStoredHandle'>,
  readTabInfo: (token: RemoteBrowserOperationToken) => Promise<BrowserTabInfo | null>,
  token: RemoteBrowserOperationToken
): Promise<{ pageId: string; tab: BrowserTabInfo } | null | undefined> {
  const { tokens } = deps
  const provisional = token.tabId
  const probe = { ...token, remotePageId: provisional }
  const release = (): void => {
    if (tokens.remotePage === provisional) {
      tokens.setRemotePage(null)
    }
  }
  tokens.setRemotePage(provisional)
  let tab: BrowserTabInfo | null
  try {
    // tabShow also starts a saved page the host has not opened yet.
    tab = await readTabInfo(probe)
    if (!tab || !tokens.isCurrent(probe)) {
      release()
      return null
    }
  } catch (error) {
    release()
    // Only a page the host truly lacks is created; a timeout must not duplicate a live page.
    if (!isRemoteBrowserPageMissingError(error)) {
      throw error
    }
    // A handle-less row has nothing to close; a page still starting on its desktop is not made here.
    const hosted = deps.frameDrawnServerTab?.(token.environmentId, provisional)?.clientHosted
    return tokens.isCurrent(token) && !hosted ? undefined : null
  }
  deps.writeStoredHandle({ environmentId: token.environmentId, remotePageId: provisional })
  return { pageId: provisional, tab }
}
