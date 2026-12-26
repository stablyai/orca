import type { AppState, AppStoreSet } from '../../types'
import type { DiffComment } from '../../../../../shared/file-review/diff-comment-types'
import {
  createDeliveredDiffCommentMatcher,
  matchesDeliveredDiffComment,
  sameReviewedCommit,
  type DiffCommentDeliverySnapshot
} from '../../../../../shared/file-review/diff-comment-mutation'
import { readOwnedDiffComments, type DiffCommentOwner } from './diff-comment-owner'
import { readDiffCommentsFromHost, writeDiffCommentsToHost } from './diff-comment-host-write'
import { hasUnconfirmedDiffCommentWrite } from './diff-comment-failure-owners'
import {
  diffCommentDeliveryFloor,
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
  snapshots: readonly DiffCommentDeliverySnapshot[]
): Promise<void> {
  return enqueueDiffCommentHostWrite(owner, async () => {
    const shown = readOwnedDiffComments(get(), owner)
    if (!shown) {
      throw new Error('The workspace copy is gone; review notes were not saved.')
    }
    // A legacy host can strip revision metadata from the save and the cleanup command.
    // Use the acknowledged floor rather than a newer optimistic body edit.
    const expected = new Map(snapshots.map((note) => [note.id, note]))
    const floor =
      snapshots.some((note) => note.reviewedCommit) && hasUnconfirmedDiffCommentWrite(owner)
        ? await readDiffCommentsFromHost(owner)
        : diffCommentDeliveryFloor(owner, shown)
    for (const note of floor) {
      const snapshot = expected.get(note.id)
      if (snapshot && !sameReviewedCommit(snapshot.reviewedCommit, note.reviewedCommit)) {
        expected.delete(note.id)
      }
    }
    const pending = snapshots.filter((snapshot) => expected.has(snapshot.id))
    if (pending.length === 0) {
      return
    }
    // Send only the conditional command so older hosts cannot mistake it for a list replacement.
    const saved = await writeDiffCommentsToHost(owner, { deliveredDiffCommentSnapshots: pending })
    if (!saved) {
      throw new Error('The workspace host did not return its review notes.')
    }
    // Why: a host that processed the command never answers with an unchanged delivered note; one that
    // dropped the unknown field (older host, stripped transport) answers with it, which is not success.
    if (saved.some(createDeliveredDiffCommentMatcher(pending))) {
      throw new DeliveredCleanupNotAppliedError()
    }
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
