// Web links a TSP surface opens route like the pane's OSC 8 links: from the pane's workspace and PTY owner.
import {
  openRoutedHttpLink,
  type HttpLinkRoutingPreferenceRequester
} from '@/lib/browser/navigation/http-link-destinations'
import type { HttpLinkSourceOwner } from '@/lib/browser/navigation/http-link-routing'

type TspLinkClick = Pick<MouseEvent, 'metaKey' | 'ctrlKey' | 'shiftKey'>

/** Opens a web link for the surface; false when `url` is not http(s), so the caller keeps the default. */
export type TspOpenLink = (url: string, event?: TspLinkClick) => boolean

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
): boolean {
  if (!/^https?:\/\//i.test(url)) {
    return false
  }
  openRoutedHttpLink(url, {
    worktreeId: pane.worktreeId,
    sourceTabId: pane.tabId,
    sourceOwner: pane.sourceOwner,
    requestOpenLinksInAppPreference: pane.requestOpenLinksInAppPreference,
    modifierHeld: Boolean(event?.shiftKey)
  })
  return true
}
