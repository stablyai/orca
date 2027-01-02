import type { AppState, AppStoreSet } from '../../types'
import type { DiffComment } from '../../../../../shared/file-review/diff-comment-types'
import { createDeliveredDiffCommentMatcher } from '../../../../../shared/file-review/diff-comment-mutation'
import {
  sameNoteText,
  type DiffCommentDeliverySnapshot
} from '#shared/file-review/diff-comment-delivery-snapshot'
import {
  contributionKey,
  contributionKeys,
  createDeliveredCleanup
} from '#shared/file-review/diff-comment-delivered-hand-over'
import { withAlso } from '#shared/file-review/ai-review-note-merge'
import { readOwnedDiffComments, type DiffCommentOwner } from './diff-comment-owner'
import { writeDiffCommentsToHost } from './diff-comment-host-write'
import {
  enqueueDiffCommentHostWrite,
  reconcileDiffCommentQueueFloor
} from './diff-comment-persistence'

/** The host answered without removing a delivered note it still holds unchanged. */
class DeliveredCleanupNotAppliedError extends Error {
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
    const sentIds = new Set(
      snapshots.flatMap((snapshot) => [
        snapshot.id,
        snapshot.aiReview?.handOver?.root ?? snapshot.id
      ])
    )
    const reconcile = (notes: DiffComment[]): DiffComment[] | null => {
      const listed = new Set(notes.map((note) => note.id))
      const takenIds = new Set([...listed, ...authoritative.keys()])
      let changed = false
      const next = notes.flatMap((note) => {
        const asked = askedById.get(note.id)
        // An edit made after the cleanup was asked reaches the host after it, so the host's answer is of
        // an older revision: the local text stays, with the joined findings of both, less the delivered
        // ones and those the host's later notes of the chain now hold.
        const root = note.aiReview?.handOver?.root ?? note.id
        const edited =
          asked !== undefined &&
          !sameNoteText(note, asked) &&
          (sentIds.has(note.id) || sentIds.has(root))
        if (!edited && !cleanup.touches(note)) {
          return [note]
        }
        const count = note.aiReview?.handOver?.count ?? 0
        const isLater = (other: DiffComment): boolean =>
          other.aiReview?.handOver?.root === root && other.aiReview.handOver.count > count
        const current = edited
          ? withoutKeys(
              cleanup.cleaned(withHostJoined(note, authoritative.get(note.id), asked), takenIds),
              chainNotes.filter(isLater).flatMap(contributionKeys)
            )
          : authoritative.get(note.id)
        const later = unlisted.filter((other) => !listed.has(other.id) && isLater(other))
        if (current === note && later.length === 0) {
          return [note]
        }
        changed = true
        later.forEach((other) => listed.add(other.id))
        return [...(current ? [current] : []), ...later]
      })
      return changed ? next : null
    }
    reconcileDiffCommentQueueFloor(set, owner, reconcile)
  })
}

// Joined findings only the host holds join; one listed when the cleanup was asked and gone from the host's
// answer was withdrawn there, and one gone here was removed here, so both stay gone.
function withHostJoined(
  note: DiffComment,
  answered: DiffComment | undefined,
  asked: DiffComment
): DiffComment {
  const tag = note.aiReview
  if (!tag || !answered?.aiReview) {
    return note
  }
  const answeredAlso = answered.aiReview.also ?? []
  const onHost = new Set(answeredAlso.map((entry) => contributionKey(entry, answered)))
  const askedAlso = asked.aiReview?.also ?? []
  const listedThen = new Set(askedAlso.map((entry) => contributionKey(entry, asked)))
  const kept = (tag.also ?? []).filter((entry) => {
    const key = contributionKey(entry, note)
    return !listedThen.has(key) || onHost.has(key)
  })
  const known = new Set(
    [...(tag.also ?? []), ...askedAlso].map((entry) => contributionKey(entry, note))
  )
  const hostOnly = answeredAlso.filter((entry) => !known.has(contributionKey(entry, answered)))
  return hostOnly.length === 0 && kept.length === (tag.also ?? []).length
    ? note
    : { ...note, aiReview: withAlso(tag, [...kept, ...hostOnly]) }
}

function withoutKeys(note: DiffComment | null, keys: string[]): DiffComment | null {
  const tag = note?.aiReview
  if (!note || !tag?.also || keys.length === 0) {
    return note
  }
  const drop = new Set(keys)
  const also = tag.also.filter((entry) => !drop.has(contributionKey(entry, note)))
  return also.length === tag.also.length ? note : { ...note, aiReview: withAlso(tag, also) }
}
