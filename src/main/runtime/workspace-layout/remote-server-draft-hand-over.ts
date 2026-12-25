import type { PureClientDesktopOverlayPatch } from '../../../shared/workspace-session/pure-client-desktop-overlay'

/** Whether a tab showing the removed entry is still open outside the window that removes it. */
export type OverlayHeldOutsideWindow = {
  readonly browserTab?: (browserTabId: string) => boolean
  readonly draft?: (draftTabKey: string) => boolean
}

/** The tab went on in another window, so its text was neither saved nor discarded. */
export const isDraftHandedOver = (
  patch: PureClientDesktopOverlayPatch,
  tabKey: string,
  heldOutside?: OverlayHeldOutsideWindow
): boolean => !patch.draftsEnded?.includes(tabKey) && heldOutside?.draft?.(tabKey) === true
