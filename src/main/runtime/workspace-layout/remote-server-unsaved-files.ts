// The files with unsaved text this computer still keeps for a paired server.

import { pureClientDraftTabKey } from '../../../shared/workspace-session/pure-client-desktop-overlay'
import { unsavedDraftFiles } from '../../../shared/workspace-session/repeated-editor-files'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import { mergeOverlayEntry } from './remote-server-desktop-overlay-mutate'
import {
  isStagedDraftsKey,
  type PersistedServerOverlay
} from './remote-server-desktop-overlay-parse'
import {
  followSavedSession,
  releaseStagedDrafts,
  type ReadMovedDrafts
} from './remote-server-moved-drafts'
import { splitRetiredTexts } from './remote-server-retired-texts'

/**
 * One key per file. `saved` counts until windows first settled on the server; later it is an old copy.
 * `liveWindowKeys`: windows save there again, so what these showed counts only from `saved`.
 */
export function unsavedServerFileKeys(
  stored: PersistedServerOverlay | undefined,
  saved: WorkspaceSessionState | null | undefined,
  {
    readMovedDrafts = () => null,
    liveWindowKeys
  }: { readMovedDrafts?: ReadMovedDrafts; liveWindowKeys?: readonly string[] } = {}
): string[] {
  // A copy, since these steps would record that a window read the texts.
  const entry = structuredClone(stored)
  if (entry) {
    releaseStagedDrafts(entry, readMovedDrafts)
    if (liveWindowKeys && entry.draftsInitialized) {
      splitRetiredTexts(entry, liveWindowKeys)
    }
    followSavedSession(entry, saved, false)
  }
  const sources = [
    mergeOverlayEntry(entry)?.openFilesWithDrafts,
    entry?.draftsInitialized ? undefined : saved?.openFilesByWorktree
  ]
  const keys = sources.flatMap((filesByWorkspace) =>
    Object.entries(filesByWorkspace ?? {}).flatMap(([worktreeId, files]) =>
      files
        .filter((file) => unsavedDraftFiles([file]).length > 0)
        .map((file) => pureClientDraftTabKey(worktreeId, file.filePath))
    )
  )
  // What is still staged belongs to a move in progress.
  const moving = Object.entries(entry?.byWindow ?? {}).flatMap(([key, { drafts }]) =>
    isStagedDraftsKey(key) ? Object.keys(drafts) : []
  )
  return [...new Set([...keys, ...moving])]
}
