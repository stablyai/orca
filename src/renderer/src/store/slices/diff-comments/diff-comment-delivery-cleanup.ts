import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import type { DiffComment } from '../../../../../shared/file-review/diff-comment-types'
import {
  createDeliveredDiffCommentMatcher,
  sameNoteText,
  type DiffCommentDeliverySnapshot
} from '../../../../../shared/file-review/diff-comment-mutation'
import { createDeliveredCleanup } from '../../../../../shared/file-review/diff-comment-delivered-hand-over'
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
  set: Parameters<StateCreator<AppState>>[0],
  get: () => AppState,
  owner: DiffCommentOwner,
  snapshots: readonly DiffCommentDeliverySnapshot[]
): Promise<void> {
  // The list as the cleanup was asked for; a later local removal must not be undone by its answer.
  const askedWith = readOwnedDiffComments(get(), owner) ?? []
  return enqueueDiffCommentHostWrite(owner, async () => {
    if (!readOwnedDiffComments(get(), owner)) {
      throw new Error('The workspace copy is gone; review notes were not saved.')
    }
    // Send only the conditional command so older hosts cannot mistake it for a list replacement.
    const saved = await writeDiffCommentsToHost(owner, { deliveredDiffCommentSnapshots: snapshots })
    if (!saved) {
      throw new Error('The workspace host did not return its review notes.')
    }
    // Why: a host that processed the command never answers with an unchanged delivered note; one that
    // dropped the unknown field (older host, stripped transport) answers with it, which is not success.
    if (saved.some(createDeliveredDiffCommentMatcher(snapshots))) {
      throw new DeliveredCleanupNotAppliedError()
    }
    const cleanup = createDeliveredCleanup(snapshots)
    const authoritative = new Map(saved.map((note) => [note.id, note]))
    // Rule: a cleaned note takes in the host's later notes of its chain that this list did not hold
    // when the cleanup was asked for; one listed then and gone now was removed here, so it stays gone.
    const chainNotes = saved.filter((note) => note.aiReview?.handOver)
    const listedThen = new Set(chainNotes.length > 0 ? askedWith.map((note) => note.id) : [])
    const unlisted = chainNotes.filter((note) => !listedThen.has(note.id))
    const askedById = new Map(askedWith.map((note) => [note.id, note]))
    const reconcile = (notes: DiffComment[]): DiffComment[] | null => {
      const listed = new Set(notes.map((note) => note.id))
      const takenIds = new Set([...listed, ...authoritative.keys()])
      let changed = false
      const next = notes.flatMap((note) => {
        if (!cleanup.touches(note)) {
          return [note]
        }
        changed = true
        const root = note.aiReview?.handOver?.root ?? note.id
        const count = note.aiReview?.handOver?.count ?? 0
        const later = unlisted.filter(
          (other) =>
            !listed.has(other.id) &&
            other.aiReview?.handOver?.root === root &&
            other.aiReview.handOver.count > count
        )
        later.forEach((other) => listed.add(other.id))
        const asked = askedById.get(note.id)
        // An edit made after the cleanup was asked reaches the host after it, so the host's answer is of
        // an older revision: the delivered findings leave the newer local one instead.
        const current =
          asked && !sameNoteText(note, asked)
            ? cleanup.cleaned(note, takenIds)
            : authoritative.get(note.id)
        return [...(current ? [current] : []), ...later]
      })
      return changed ? next : null
    }
    reconcileDiffCommentQueueFloor(set, owner, reconcile)
  })
}
