import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import type { DiffComment } from '../../../../../shared/file-review/diff-comment-types'
import {
  createDeliveredDiffCommentMatcher,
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
    // A finding the host handed over from a cleaned note takes that note's place.
    const successors = new Map<string, DiffComment[]>()
    for (const note of saved) {
      const from = note.aiReview?.handOver?.from
      if (from) {
        successors.set(from, [...(successors.get(from) ?? []), note])
      }
    }
    const reconcile = (notes: DiffComment[]): DiffComment[] | null => {
      const listed = new Set(notes.map((note) => note.id))
      let changed = false
      const next = notes.flatMap((note) => {
        if (!cleanup.touches(note)) {
          return [note]
        }
        changed = true
        const current = authoritative.get(note.id)
        const handedOver = (successors.get(note.id) ?? []).filter((s) => !listed.has(s.id))
        handedOver.forEach((s) => listed.add(s.id))
        return [...(current ? [current] : []), ...handedOver]
      })
      return changed ? next : null
    }
    reconcileDiffCommentQueueFloor(set, owner, reconcile)
  })
}
