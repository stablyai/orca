// One window's report of its unsaved texts and local pages, applied to the server's stored entry.

import type { PureClientDesktopOverlayPatch } from '../../../shared/workspace-session/pure-client-desktop-overlay'
import {
  emptyOverlayBucket,
  type PersistedServerOverlay
} from './remote-server-desktop-overlay-parse'
import { isDraftHandedOver, type OverlayHeldOutsideWindow } from './remote-server-draft-hand-over'
import { dropShownMovedDrafts, setMovedDraftsApart } from './remote-server-moved-drafts'
import type { RecoveredTexts } from './remote-server-recovered-texts'
import { notClosedCheck } from './remote-server-unlisted-workspaces'

export function applyContentPatchToEntry(
  environmentId: string,
  entry: PersistedServerOverlay,
  windowKey: string,
  patch: PureClientDesktopOverlayPatch,
  recoveredTexts: RecoveredTexts,
  moved: { readonly isUnread: boolean; readonly isReloadPending: boolean },
  isWindowLive?: (key: string) => boolean,
  heldOutside?: OverlayHeldOutsideWindow
): boolean {
  if (moved.isUnread) {
    const bucket = entry.byWindow[windowKey] ?? emptyOverlayBucket()
    const notClosed = notClosedCheck(bucket, patch.workspacesGone, heldOutside)
    const ended = patch.draftsRemove?.filter(
      (key) => !isDraftHandedOver(patch, key, notClosed.draft(bucket.drafts[key]), heldOutside)
    )
    setMovedDraftsApart(entry, windowKey, ended)
    dropShownMovedDrafts(entry, patch.draftsSet)
  }
  return recoveredTexts.applyPatch(
    environmentId,
    entry,
    windowKey,
    patch,
    isWindowLive,
    heldOutside,
    moved.isReloadPending || moved.isUnread
  )
}
