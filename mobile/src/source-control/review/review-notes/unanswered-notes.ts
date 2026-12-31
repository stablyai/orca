import type { DiffComment } from '#shared/file-review/diff-comment-types'
import { isRpcDeliveryUnknown } from '../../../transport/rpc/rpc-delivery-ambiguity'

type NewNote = Pick<
  DiffComment,
  'worktreeId' | 'filePath' | 'scope' | 'startLine' | 'lineNumber' | 'body'
>

// Notes whose save lost its reply. The computer may hold them, so the same note sent again keeps its id and
// can't be there twice.
const unanswered = new Map<string, string>()

const noteKey = ({ worktreeId, filePath, scope, startLine, lineNumber, body }: NewNote): string =>
  JSON.stringify([worktreeId, filePath, scope, startLine, lineNumber, body.trim()])

export function newNoteId(note: NewNote): string {
  return (
    unanswered.get(noteKey(note)) ?? `mobile-${Date.now()}-${Math.random().toString(36).slice(2)}`
  )
}

/** Saves a new note, keeping its id for another try if the answer goes with the connection. */
export async function saveNewNote(note: DiffComment, save: () => Promise<void>): Promise<void> {
  try {
    await save()
    unanswered.delete(noteKey(note))
  } catch (error) {
    if (isRpcDeliveryUnknown(error)) {
      unanswered.set(noteKey(note), note.id)
    }
    throw error
  }
}
