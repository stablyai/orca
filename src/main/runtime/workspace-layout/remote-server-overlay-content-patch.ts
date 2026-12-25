// One window's report of its unsaved texts and local pages, applied to the server's stored entry.

import type { PureClientDesktopOverlayPatch } from '../../../shared/workspace-session/pure-client-desktop-overlay'
import { applyOverlayPatchToEntry } from './remote-server-desktop-overlay-mutate'
import type { PersistedServerOverlay } from './remote-server-desktop-overlay-parse'
import { isDraftHandedOver, type OverlayHeldOutsideWindow } from './remote-server-draft-hand-over'
import { setMovedDraftsApart } from './remote-server-moved-drafts'
import {
  dropRecoveredTexts,
  withoutRecoveredTexts,
  type RecoveredTextsByPage
} from './remote-server-recovered-texts'

export function applyContentPatchToEntry(
  entry: PersistedServerOverlay,
  windowKey: string,
  patch: Omit<PureClientDesktopOverlayPatch, 'tabSelectionSet'>,
  heldByPages: RecoveredTextsByPage,
  moved: { readonly isUnread: boolean; readonly isReloadPending: boolean },
  isWindowLive?: (key: string) => boolean,
  heldOutside?: OverlayHeldOutsideWindow
): boolean {
  if (moved.isUnread) {
    const ended = patch.draftsRemove?.filter((key) => !isDraftHandedOver(patch, key, heldOutside))
    setMovedDraftsApart(entry, windowKey, ended)
  }
  const isRecovered = dropRecoveredTexts(
    entry,
    heldByPages,
    windowKey,
    patch.draftsRecovered ?? {},
    isWindowLive
  )
  const isPatched = applyOverlayPatchToEntry(
    entry,
    windowKey,
    withoutRecoveredTexts(heldByPages, windowKey, patch),
    isWindowLive,
    heldOutside,
    moved.isReloadPending || moved.isUnread
  )
  return isRecovered || isPatched
}
