import type { PureClientDesktopOverlayPatch } from '#shared/workspace-session/pure-client-desktop-overlay'
import type { ListedLayoutOf } from './remote-server-unlisted-workspaces'

/** Whether a tab showing the removed entry is still open outside the window that removes it. */
export type OverlayHeldOutsideWindow = {
  readonly browserTab?: (browserTabId: string) => boolean
  readonly browserAnnotation?: (pageId: string) => boolean
  readonly draft?: (draftTabKey: string) => boolean
  /** The server's current list. */
  readonly layoutOf?: ListedLayoutOf
}

/** The tab went on in another window, or its workspace went missing: the text was neither saved nor discarded. */
export const isDraftHandedOver = (
  patch: PureClientDesktopOverlayPatch,
  tabKey: string,
  keptUnlisted: boolean,
  heldOutside?: OverlayHeldOutsideWindow
): boolean =>
  !patch.draftsEnded?.includes(tabKey) && (keptUnlisted || heldOutside?.draft?.(tabKey) === true)
