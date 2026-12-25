// Which windows' unsaved texts of one file replace each other, and which were typed apart.

import type { PureClientDraft } from '../../../shared/workspace-session/pure-client-desktop-overlay'
import { foldRepeatedEditorFile } from '../../../shared/workspace-session/repeated-editor-files'
import type { PersistedOpenFile } from '../../../shared/workspace-session/workspace-session-state-types'
import type { PersistedServerOverlay } from './remote-server-desktop-overlay-parse'

type ByWindow = PersistedServerOverlay['byWindow']

/** A window's text as others read it: the stored one it never had stays beside it. */
export function readableDraft(
  { startedHere, ...file }: PureClientDraft,
  stored: PersistedOpenFile | undefined
): PersistedOpenFile {
  return startedHere && stored ? foldRepeatedEditorFile(file, stored) : file
}

/** A text typed over a clean copy leaves its window: no other window had it, so none holds a newer copy. */
export function markTypedApart(
  byWindow: ByWindow,
  tabKey: string,
  isOtherWindow: (windowKey: string) => boolean
): void {
  for (const [windowKey, { drafts }] of Object.entries(byWindow)) {
    if (drafts[tabKey] && isOtherWindow(windowKey)) {
      drafts[tabKey] = { ...drafts[tabKey], startedHere: true }
    }
  }
}

/** A window took `text` over from another one, so its own is the newer copy from now on. */
export function noteTextTakenOver(byWindow: ByWindow, tabKey: string, text: PureClientDraft): void {
  for (const { drafts } of Object.values(byWindow)) {
    const held = drafts[tabKey]
    if (held?.startedHere && held.dirtyDraftContent === text.dirtyDraftContent) {
      const { startedHere: _startedHere, ...taken } = held
      drafts[tabKey] = taken
    }
  }
}
