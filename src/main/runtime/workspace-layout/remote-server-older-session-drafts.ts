// Texts an older Orca left in the old SSH session of a moved project, handed to the server's windows once.

import { createHash } from 'node:crypto'
import { pureClientDraftTabKey } from '../../../shared/workspace-session/pure-client-desktop-overlay'
import {
  foldRepeatedEditorFiles,
  unsavedDraftFiles
} from '../../../shared/workspace-session/repeated-editor-files'
import type { PersistedOpenFile } from '../../../shared/workspace-session/workspace-session-state-types'
import type { PersistedServerOverlay } from './remote-server-desktop-overlay-parse'
import type { MovedDrafts } from './remote-server-moved-drafts'

const tabKeyOf = (file: PersistedOpenFile): string =>
  pureClientDraftTabKey(file.worktreeId, file.filePath)

const textHash = (text: PersistedOpenFile): string =>
  createHash('sha256')
    .update(`${tabKeyOf(text)}\0${text.dirtyDraftContent}`)
    .digest('hex')

/** Kept beside the ids of handled moves, so a text the user discarded since is not offered again. */
const offeredId = (text: PersistedOpenFile): string => `offered-text:${textHash(text)}`
const movedId = (text: PersistedOpenFile): string => `moved-text:${textHash(text)}`

/** Found in the old session with no proof that it was typed after the move. */
const foundId = (text: PersistedOpenFile): string => `found-text:${textHash(text)}`

/** Every text the old session held at that time is recorded, so any other one was typed there since. */
const textsRecordedId = (migrationId: string): string => `old-session-texts-recorded:${migrationId}`

const textIds = (
  { migrationId, drafts }: Pick<MovedDrafts, 'migrationId' | 'drafts'>,
  idOf: (text: PersistedOpenFile) => string
): string[] => [
  ...Object.values(drafts).flatMap((files) => unsavedDraftFiles(files).map(idOf)),
  textsRecordedId(migrationId)
]

export const movedTextIds = (moved: Pick<MovedDrafts, 'migrationId' | 'drafts'>): string[] =>
  textIds(moved, movedId)

export const foundTextIds = (found: Pick<MovedDrafts, 'migrationId' | 'drafts'>): string[] =>
  textIds(found, foundId)

export function holdsTextsTypedSince(
  { movesWithEditsHandled }: PersistedServerOverlay,
  { migrationId, drafts }: Pick<MovedDrafts, 'migrationId' | 'drafts'>
): boolean {
  const handled = new Set(movesWithEditsHandled)
  return (
    handled.has(textsRecordedId(migrationId)) &&
    Object.values(drafts).some((files) =>
      unsavedDraftFiles(files).some(
        (text) => !handled.has(movedId(text)) && !handled.has(foundId(text))
      )
    )
  )
}

/** The texts no window of this server was given yet, one record per file, with their ids; null when none is new. */
export function newOlderSessionDrafts(
  entry: PersistedServerOverlay,
  drafts: MovedDrafts['drafts'],
  wasUsed: boolean
): { drafts: MovedDrafts['drafts']; textIds: string[] } | null {
  const handled = new Set(entry.movesWithEditsHandled)
  const held = new Set(
    Object.values(entry.byWindow).flatMap((bucket) =>
      unsavedDraftFiles(Object.values(bucket.drafts)).map(textHash)
    )
  )
  const offeredIds: string[] = []
  const fresh = Object.entries(drafts).map(([worktreeId, files]) => [
    worktreeId,
    foldRepeatedEditorFiles(
      unsavedDraftFiles(files).filter((text) => {
        // Before a window settled, only the server's saved session held a moved text, and an older Orca empties that.
        if (
          handled.has(offeredId(text)) ||
          (entry.draftsInitialized &&
            (handled.has(movedId(text)) || (!wasUsed && handled.has(foundId(text)))))
        ) {
          return false
        }
        offeredIds.push(offeredId(text))
        return !held.has(textHash(text))
      })
    )
  ])
  return offeredIds.length > 0 ? { drafts: Object.fromEntries(fresh), textIds: offeredIds } : null
}
