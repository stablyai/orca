import type { AppState, AppStoreSet } from '../../types'
import type { DiffComment } from '../../../../../shared/file-review/diff-comment-types'
import {
  createDeliveredDiffCommentMatcher,
  matchesDeliveredDiffComment,
  type DiffCommentDeliverySnapshot
} from '../../../../../shared/file-review/diff-comment-mutation'
import { readOwnedDiffComments, type DiffCommentOwner } from './diff-comment-owner'
import { writeDiffCommentsToHost } from './diff-comment-host-write'
import {
  enqueueDiffCommentHostWrite,
  reconcileDiffCommentQueueFloor
} from './diff-comment-persistence'

/** The host answered without removing a delivered note it still holds unchanged. */
export class DeliveredCleanupNotAppliedError extends Error {
  constructor() {
    super('The workspace host kept the delivered review notes; it may not support removing them.')
  }
}

export function enqueueDeliveredDiffCommentCleanup(
  set: AppStoreSet,
  get: () => AppState,
  owner: DiffCommentOwner,
  snapshots: readonly DiffCommentDeliverySnapshot[],
  retain: boolean
): Promise<void> {
  return enqueueDiffCommentHostWrite(owner, async () => {
    const shown = readOwnedDiffComments(get(), owner)
    if (!shown) {
      throw new Error('The workspace copy is gone; review notes were not saved.')
    }
    const delivered = createDeliveredDiffCommentMatcher(snapshots)
    const sentAt = Date.now()
    // Only the sent marker differs from the base. The host merges it into matching revisions.
    const saved = await writeDiffCommentsToHost(
      owner,
      retain
        ? {
            diffCommentsBase: shown,
            diffComments: shown.map((note) =>
              !note.sentAt && delivered(note) ? { ...note, sentAt } : note
            )
          }
        : { deliveredDiffCommentSnapshots: snapshots }
    )
    if (!saved) {
      throw new Error('The workspace host did not return its review notes.')
    }
    // A host may ignore an unsupported request. Verify the receipt before releasing the send hold.
    if (saved.some((note) => delivered(note) && (!retain || !note.sentAt))) {
      throw new DeliveredCleanupNotAppliedError()
    }
    const expected = new Map(snapshots.map((note) => [note.id, note]))
    const authoritative = new Map(saved.map((note) => [note.id, note]))
    const reconcile = (notes: DiffComment[]): DiffComment[] | null => {
      let changed = false
      const next = notes.flatMap((note) => {
        const snapshot = expected.get(note.id)
        if (!snapshot || !matchesDeliveredDiffComment(note, snapshot)) {
          return [note]
        }
        changed = true
        const current = authoritative.get(note.id)
        return current ? [current] : []
      })
      return changed ? next : null
    }
    reconcileDiffCommentQueueFloor(set, owner, reconcile)
  })
}
