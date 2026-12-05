import type { DiffComment } from '../../../../../shared/file-review/diff-comment-types'
import {
  matchesDeliveredDiffComment,
  type DiffCommentDeliverySnapshot
} from '../../../../../shared/file-review/diff-comment-mutation'
import { diffCommentVersion } from '../../../../../shared/file-review/folder-diff-comment-merge'
import { NOTHING_SATISFIED, type FolderNoteAction } from './folder-note-actions'
import { sentActions, settle, type ProtectedCopy } from './folder-note-protected-copy'

// Why a guard here: the host's merge replaces a note it holds whatever version that is, so a queued
// edit made from a delivered revision a cleanup removed would replace a peer's re-add of the same id.

/**
 * Per id, the first queued action of this incarnation made after the cleanup that changes it. Only
 * that action can rest on the exact delivered revision the cleanup removed (or may have removed).
 */
export function firstEditsAfter(
  pending: readonly FolderNoteAction[],
  seq: number,
  incarnation: { createdAt: number | undefined; pairingRevision: number | undefined },
  ids: ReadonlySet<string>
): Map<string, FolderNoteAction> {
  const first = new Map<string, FolderNoteAction>()
  for (const action of pending) {
    if (
      action.seq <= seq ||
      action.refusedUnsent ||
      action.expectedCreatedAt !== incarnation.createdAt ||
      action.pairingRevision !== incarnation.pairingRevision
    ) {
      continue
    }
    for (const id of action.delta.keys()) {
      if (ids.has(id) && !first.has(id)) {
        first.set(id, action)
      }
    }
  }
  return first
}

function sameVersion(a: DiffComment | undefined, b: DiffComment | undefined): boolean {
  return a === b || diffCommentVersion(a) === diffCommentVersion(b)
}

export function borrowPromotedEditVersions(
  pending: readonly FolderNoteAction[],
  action: FolderNoteAction
): void {
  if (pending.length === 0 || action.delta.size === 0) {
    return
  }
  const remaining = new Set(action.delta.keys())
  for (let index = pending.length - 1; index >= 0 && remaining.size > 0; index -= 1) {
    const earlier = pending[index]
    for (const [id, after] of earlier.delta) {
      // Promotion is the only path that removes a changed id from before or adds it to borrowed.
      if (
        remaining.delete(id) &&
        (!earlier.before.has(id) || earlier.borrowed.has(id)) &&
        sameVersion(action.before.get(id), after)
      ) {
        action.borrowed.set(id, earlier)
      }
    }
  }
}

/**
 * `first`, then each later queued action on `id` made from the version the one before it left. An
 * action made from another version (a peer's note the display showed meanwhile) ends the chain.
 */
function editChain(
  pending: readonly FolderNoteAction[],
  first: FolderNoteAction,
  id: string
): FolderNoteAction[] {
  const chain = [first]
  let left = first.delta.get(id)
  for (const action of pending) {
    if (action.seq <= first.seq || !action.delta.has(id)) {
      continue
    }
    if (!sameVersion(action.before.get(id), left)) {
      break
    }
    chain.push(action)
    left = action.delta.get(id)
  }
  return chain
}

function madeFromDelivered(
  action: FolderNoteAction,
  id: string,
  expected: ReadonlyMap<string, DiffCommentDeliverySnapshot>
): boolean {
  const before = action.before.get(id)
  const snapshot = expected.get(id)
  return !!before && !!snapshot && matchesDeliveredDiffComment(before, snapshot)
}

/**
 * Refuses, unsent, each first action made from the delivered revision and the queued actions that
 * carry its version forward. Each settles its caller with nothing done.
 */
export function refuseEditsFromRemoved(
  copy: ProtectedCopy,
  edits: ReadonlyMap<string, FolderNoteAction>,
  expected: ReadonlyMap<string, DiffCommentDeliverySnapshot>
): boolean {
  let refused = false
  for (const [id, first] of edits) {
    if (!madeFromDelivered(first, id, expected)) {
      continue
    }
    for (const action of editChain(copy.pending, first, id)) {
      if (!action.refusedUnsent && !sentActions.has(action)) {
        action.refusedUnsent = 'unconfirmed'
        settle(copy, action, NOTHING_SATISFIED)
        refused = true
      }
    }
  }
  return refused
}

/**
 * After a checked removal on the same floor: the first direct edit made from the removed revision
 * becomes add-if-absent, and each action that carries its version forward takes effect only if the
 * one before it did, so a lost add never lets a later edit replace a peer's re-add.
 */
export function promoteFirstEdits(
  copy: ProtectedCopy,
  edits: ReadonlyMap<string, FolderNoteAction>,
  expected: ReadonlyMap<string, DiffCommentDeliverySnapshot>
): void {
  for (const [id, first] of edits) {
    const after = first.delta.get(id)
    const snapshot = expected.get(id)
    if (
      !madeFromDelivered(first, id, expected) ||
      !after ||
      !snapshot ||
      matchesDeliveredDiffComment(after, snapshot)
    ) {
      continue
    }
    first.before.delete(id)
    const chain = editChain(copy.pending, first, id)
    for (let index = 1; index < chain.length; index += 1) {
      chain[index].borrowed.set(id, chain[index - 1])
    }
  }
}
