import { openExternalLink } from '../../platform/external-links/external-link'
import type { MobileLinkOpenMode } from '../../storage/preferences'
import { isBlankBrowserUrl } from '../pane-view/browser-url'
import { isHostLocalBrowserUrl, phoneOpenableBrowserUrl } from './phone-openable-browser-url'

/**
 * Where a web link tapped in terminal output or chat opens. Loopback/host-local URLs name the host
 * and must never leak to the phone's external browser when host browser streaming is unavailable.
 */
export function openMobileWebLink(
  url: string,
  mode: MobileLinkOpenMode,
  openInOrca: ((url: string) => void) | undefined,
  ask: (url: string) => void,
  onBlockedLocalUrl?: (url: string) => void
): void {
  // Check loopback/host-local URLs BEFORE applying mode === 'ask' or falling back to openExternalLink.
  if (isHostLocalBrowserUrl(url)) {
    if (openInOrca) {
      openInOrca(url)
    } else if (onBlockedLocalUrl) {
      onBlockedLocalUrl(url)
    } else {
      ask(url)
    }
    return
  }
  if (mode === 'ask') {
    ask(url)
    return
  }
  if (mode === 'orca-browser' && openInOrca) {
    openInOrca(url)
    return
  }
  const externalUrl = phoneOpenableBrowserUrl(url)
  if (externalUrl) {
    void openExternalLink(externalUrl)
  } else if (!isBlankBrowserUrl(url) && /^https?:\/\//i.test(url.trim())) {
    // Public HTTP(S) link exceeds the shell's external-link length cap: still offer Orca browser / Copy link.
    ask(url)
  }
}
