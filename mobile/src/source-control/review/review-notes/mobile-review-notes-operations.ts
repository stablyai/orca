import type {
  DiffComment,
  MobileDiffReviewState
} from '../../../../../src/shared/file-review/diff-comment-types'
import { translate } from '../../../i18n/mobile-i18n'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { interpretOrThrowRefusalMessage } from '../../../transport/rpc/rpc-refusal-message'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../../transport/rpc/rpc-operation-result-reader'
import { sessionWorktreeRecordSchema } from '../../../worktree/catalog/session-worktree-record-reply-schema'
import { normalizeMobileDiffComments } from './mobile-diff-comments'
import {
  createDeliveredDiffCommentMatcher,
  filterRevisionsStillListed
} from '../../../../../src/shared/file-review/diff-comment-mutation'
import { enqueueReviewNotesRequest, type ReviewNotesSync } from './mobile-review-notes-sync'

// Preserve host refusal text for optimistic rollback; the reply's record carries the host's merged notes.
export const sessionWorktreeNotesWrite = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'worktree.set-review-notes',
    method: 'worktree.set',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    // Acceptance stays as before; an unreadable record only means no merged notes to show.
    read: rpcResultVariant('worktree-notes-written', sessionWorktreeRecordSchema.catch(undefined))
  })
)

export type ViewedWrite = { key: string; state: MobileDiffReviewState }

export async function persistMobileDiffReview(
  client: RpcClient,
  worktreeId: string,
  comments: readonly DiffComment[],
  base: readonly DiffComment[],
  viewed?: ViewedWrite
) {
  const response = await sessionWorktreeNotesWrite.request(client, {
    worktree: `id:${worktreeId}`,
    diffComments: [...comments],
    diffCommentsBase: [...base],
    // Older hosts still accept the full snapshot for a Viewed action.
    ...(viewed && { mobileDiffReview: viewed.state, mobileDiffReviewFileKey: viewed.key })
  })
  return interpretOrThrowRefusalMessage(
    () => sessionWorktreeNotesWrite.interpret(response),
    translate('session.useDiffReviewCommentActions.saveStateFailed', 'Failed to save review state')
  )
}

/** Conditional cleanup deliberately sends no list replacement, even to an older host. */
export function persistDeliveredMobileReviewNotes(
  client: RpcClient | null,
  worktreeId: string,
  sync: ReviewNotesSync,
  delivered: readonly DiffComment[],
  show: () => void
): Promise<void> {
  return enqueueReviewNotesRequest(sync, async () => {
    if (!client) {
      throw new Error(translate('common.waitingForHost', 'Waiting for host…'))
    }
    const pending = filterRevisionsStillListed(delivered, sync.host)
    if (pending.length === 0) {
      return
    }
    const fallback = translate(
      'session.useDiffComments.saveNotesFailed',
      'Failed to save review notes'
    )
    // A delivery cleanup may wait for reconnect; the host still has to compare the snapshot.
    const response = await sessionWorktreeNotesWrite.request(
      client,
      { worktree: `id:${worktreeId}`, deliveredDiffCommentSnapshots: pending },
      {}
    )
    const saved = interpretOrThrowRefusalMessage(
      () => sessionWorktreeNotesWrite.interpret(response),
      fallback
    )
    if (!Array.isArray(saved?.diffComments)) {
      throw new Error(fallback)
    }
    sync.host = normalizeMobileDiffComments(saved.diffComments, worktreeId)
    show()
    if (sync.host.some(createDeliveredDiffCommentMatcher(pending))) {
      throw new Error(fallback)
    }
  })
}
