import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import type { DiffComment } from '../../../../../shared/file-review/diff-comment-types'
import {
  createDeliveredDiffCommentMatcher,
  matchesDeliveredDiffComment,
  type DiffCommentDeliverySnapshot
} from '../../../../../shared/file-review/diff-comment-mutation'
import {
  diffCommentOwnerKey,
  readOwnedDiffComments,
  type DiffCommentOwner
} from './diff-comment-owner'
import { writeDiffCommentsToHost } from './diff-comment-host-write'
import {
  captureDiffCommentQueueFloor,
  enqueueDiffCommentHostWrite,
  reconcileDiffCommentQueueFloor
} from './diff-comment-persistence'

import { captureFolderDeliveredCleanup } from './folder-note-delivered-cleanup'
import { isFolderNoteProtectionActive } from './folder-note-protection'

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
  snapshots: readonly DiffCommentDeliverySnapshot[],
  delivery: {
    snapshots: readonly DiffCommentDeliverySnapshot[]
    onProtected: () => void
    onUncertain: (removed: readonly DiffCommentDeliverySnapshot[]) => void
  }
): Promise<void> {
  const folder =
    owner.kind === 'folder'
      ? captureFolderDeliveredCleanup({
          owner,
          get,
          set,
          snapshots,
          delivered: delivery.snapshots,
          floorGuard: (displayed) => captureDiffCommentQueueFloor(owner, displayed),
          reconcileFloor: (reconcile, publish) => {
            reconcileDiffCommentQueueFloor(set, owner, reconcile, { get, publish })
          },
          onUncertain: delivery.onUncertain
        })
      : undefined
  const run = async (): Promise<void> => {
    try {
      if (folder && isFolderNoteProtectionActive(diffCommentOwnerKey(owner))) {
        delivery.onProtected()
        if (await folder.runProtected()) {
          return
        }
      }
      if (folder && !folder.isLive()) {
        throw new Error('The workspace copy is gone; review notes were not saved.')
      }
      await runOrdinary()
    } finally {
      folder?.finish()
    }
  }
  const runOrdinary = async (): Promise<void> => {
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
    if (folder && !folder.isLive()) {
      return
    }
    reconcileDiffCommentQueueFloor(set, owner, reconcile)
  }
  return enqueueDiffCommentHostWrite(owner, run)
}
