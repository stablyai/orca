// Web links a TSP surface opens route like the pane's OSC 8 links: from the pane's workspace and PTY owner.
import {
  openRoutedHttpLink,
  type HttpLinkRoutingPreferenceRequester
} from '@/lib/browser/navigation/http-link-destinations'
import type { HttpLinkSourceOwner } from '@/lib/browser/navigation/http-link-routing'

type TspLinkClick = Pick<MouseEvent, 'metaKey' | 'ctrlKey' | 'shiftKey'>

/** Opens a web link for the surface; anything that is not http(s) is ignored. */
export type TspOpenLink = (url: string, event?: TspLinkClick) => void

/** The URL as the browser would parse it (padding stripped, tabs and newlines dropped); null unless http(s). */
function parseTspWebLink(url: string): string | null {
  if (!URL.canParse(url)) {
    return null
  }
  const parsed = new URL(url)
  return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : null
}

export function openTspPaneLink(
  url: string,
  event: TspLinkClick | undefined,
  pane: {
    worktreeId: string
    tabId: string
    /** Resolved per click: the pane's PTY (and its owner) can change after the cover mounts. */
    sourceOwner: HttpLinkSourceOwner
    requestOpenLinksInAppPreference?: HttpLinkRoutingPreferenceRequester
  }
): void {
  const href = parseTspWebLink(url)
  if (href === null) {
    return
  }
  openRoutedHttpLink(href, {
    worktreeId: pane.worktreeId,
    sourceTabId: pane.tabId,
    sourceOwner: pane.sourceOwner,
    requestOpenLinksInAppPreference: pane.requestOpenLinksInAppPreference,
    modifierHeld: Boolean(event?.shiftKey)
  })
}
