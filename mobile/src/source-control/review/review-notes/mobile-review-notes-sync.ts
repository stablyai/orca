import {
  createDeliveredDiffCommentMatcher,
  mergeDiffCommentMutation
} from '#shared/file-review/diff-comment-mutation'
import {
  matchesDeliveredDiffComment,
  type DiffCommentDeliverySnapshot
} from '#shared/file-review/diff-comment-delivery-snapshot'
import type { DiffComment } from '#shared/file-review/diff-comment-types'

export type PendingReviewNotesChange =
  | { kind: 'mutation'; base: DiffComment[]; next: DiffComment[] }
  | { kind: 'delivered-cleanup'; snapshots: readonly DiffCommentDeliverySnapshot[] }

/** One workspace's notes: the host's last list, the phone's unanswered saves and their request queue. */
export type ReviewNotesSync = {
  active: boolean
  busyCount: number
  host: DiffComment[]
  pending: PendingReviewNotesChange[]
  queue: Promise<unknown>
}

export function createReviewNotesSync(): ReviewNotesSync {
  return { active: true, busyCount: 0, host: [], pending: [], queue: Promise.resolve() }
}

function removeDeliveredNotes(
  comments: readonly DiffComment[],
  snapshots: readonly DiffCommentDeliverySnapshot[]
): DiffComment[] {
  const wasDelivered = createDeliveredDiffCommentMatcher(snapshots)
  return comments.filter((comment) => !wasDelivered(comment))
}

function toDeliverySnapshot(comment: DiffComment): DiffCommentDeliverySnapshot {
  return {
    id: comment.id,
    body: comment.body,
    filePath: comment.filePath,
    lineNumber: comment.lineNumber,
    ...(comment.startLine !== undefined ? { startLine: comment.startLine } : {}),
    ...(comment.selectedText !== undefined ? { selectedText: comment.selectedText } : {}),
    ...(comment.source !== undefined ? { source: comment.source } : {}),
    ...(comment.updatedAt !== undefined ? { updatedAt: comment.updatedAt } : {}),
    // The sent text includes the review tag, so the host hands a since-joined finding over instead of dropping it.
    ...(comment.aiReview !== undefined ? { aiReview: comment.aiReview } : {})
  }
}

// What the phone shows: the host's list with every unanswered phone save replayed on top.
export function reviewNotesView(sync: ReviewNotesSync): DiffComment[] {
  return sync.pending.reduce(
    (list, change) =>
      change.kind === 'delivered-cleanup'
        ? removeDeliveredNotes(list, change.snapshots)
        : mergeDiffCommentMutation(change.base, list, change.next),
    sync.host
  )
}

// Why: one request at a time, so each reply already holds this phone's earlier saves.
export function enqueueReviewNotesRequest<T>(
  sync: ReviewNotesSync,
  run: () => Promise<T>
): Promise<T> {
  const result = sync.queue.then(run)
  sync.queue = result.catch(() => undefined)
  return result
}

type ClearDeliveredReviewNotesParams = {
  sync: ReviewNotesSync
  delivered: readonly DiffComment[]
  currentComments: () => readonly DiffComment[]
  show: () => void
  clearOnHost: (
    snapshots: readonly DiffCommentDeliverySnapshot[],
    onHostComments: (comments: DiffComment[]) => void
  ) => Promise<DiffComment[] | undefined>
}

export async function clearDeliveredReviewNotes({
  sync,
  delivered,
  currentComments,
  show,
  clearOnHost
}: ClearDeliveredReviewNotesParams): Promise<void> {
  const snapshots = delivered.map(toDeliverySnapshot)
  if (snapshots.length === 0) {
    return
  }
  const shownById = new Map(currentComments().map((comment) => [comment.id, comment]))
  // Skip only when every delivered note is already shown with newer text and no pending save could restore it.
  if (
    sync.pending.length === 0 &&
    snapshots.every((snapshot) => {
      const visible = shownById.get(snapshot.id)
      return visible !== undefined && !matchesDeliveredDiffComment(visible, snapshot)
    })
  ) {
    return
  }
  const pending: PendingReviewNotesChange = { kind: 'delivered-cleanup', snapshots }
  sync.pending = [...sync.pending, pending]
  show()
  try {
    await enqueueReviewNotesRequest(sync, async () => {
      const hostById = new Map(sync.host.map((comment) => [comment.id, comment]))
      const toClear = snapshots.filter((snapshot) => {
        const current = hostById.get(snapshot.id)
        // Keep snapshots absent from sync.host too: a disconnect clears sync.host before reload.
        return current === undefined || matchesDeliveredDiffComment(current, snapshot)
      })
      if (toClear.length === 0) {
        sync.pending = sync.pending.filter((entry) => entry !== pending)
        show()
        return
      }
      const saved = await clearOnHost(toClear, (hostComments) => {
        sync.host = hostComments
      })
      sync.pending = sync.pending.filter((entry) => entry !== pending)
      sync.host = saved ?? removeDeliveredNotes(sync.host, toClear)
      show()
    })
  } catch (err) {
    sync.pending = sync.pending.filter((entry) => entry !== pending)
    show()
    throw err
  }
}
