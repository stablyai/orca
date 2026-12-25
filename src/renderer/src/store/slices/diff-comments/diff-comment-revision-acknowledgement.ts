import type {
  DiffComment,
  ReviewedCommit
} from '../../../../../shared/file-review/diff-comment-types'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'

function sameReviewedCommit(a: ReviewedCommit | undefined, b: ReviewedCommit | undefined): boolean {
  return a?.commitOid === b?.commitOid && a?.parentOid === b?.parentOid
}

export function reconcileReviewedCommitAcknowledgement(
  requested: DiffComment[],
  saved: DiffComment[] | undefined,
  reconcile: (update: (notes: DiffComment[]) => DiffComment[] | null) => void
): void {
  if (!requested.some((note) => note.reviewedCommit)) {
    return
  }
  const savedById = new Map(saved?.map((note) => [note.id, note]))
  const changes = new Map<string, { before: ReviewedCommit; after: ReviewedCommit | undefined }>()
  for (const note of requested) {
    const after = savedById.get(note.id)?.reviewedCommit
    if (note.reviewedCommit && !sameReviewedCommit(note.reviewedCommit, after)) {
      changes.set(note.id, { before: note.reviewedCommit, after })
    }
  }
  if (changes.size === 0) {
    return
  }
  // Older hosts can retain the note body but drop its unknown revision field.
  reconcile((notes) => {
    let changed = false
    const next = notes.map((note) => {
      const revision = changes.get(note.id)
      if (!revision || !sameReviewedCommit(note.reviewedCommit, revision.before)) {
        return note
      }
      changed = true
      return { ...note, reviewedCommit: revision.after }
    })
    return changed ? next : null
  })
  toast.warning(
    translate(
      'components.notes.reviewCommitUnconfirmed',
      'The workspace host did not confirm the review note’s commit revision.'
    )
  )
}
