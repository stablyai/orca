import { useCallback } from 'react'
import { filterRevisionsStillListed } from '../../../../../src/shared/file-review/diff-comment-mutation'
import type { DiffComment } from '../../../../../src/shared/file-review/diff-comment-types'
import { translate } from '../../../i18n/mobile-i18n'
import { triggerError } from '../../../platform/haptics/haptics'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { persistDeliveredMobileReviewNotes } from './mobile-review-notes-operations'
import type { ReviewNotesSync } from './mobile-review-notes-sync'

export function useMobileDeliveredNoteCleanup({
  client,
  worktreeId,
  sync,
  diffCommentsRef,
  setDiffCommentBusy,
  showDiffComments,
  showToast
}: {
  client: RpcClient | null
  worktreeId: string
  sync: ReviewNotesSync
  diffCommentsRef: { current: DiffComment[] }
  setDiffCommentBusy: (busy: boolean) => void
  showDiffComments: (sync: ReviewNotesSync) => void
  showToast: (message: string, duration: number) => void
}) {
  return useCallback(
    async (delivered: readonly DiffComment[]): Promise<void> => {
      if (filterRevisionsStillListed(delivered, diffCommentsRef.current).length === 0) {
        return
      }
      setDiffCommentBusy(true)
      try {
        await persistDeliveredMobileReviewNotes(client, worktreeId, sync, delivered, () =>
          showDiffComments(sync)
        )
      } catch {
        triggerError()
        showToast(
          translate('session.useDiffComments.saveNotesFailed', 'Failed to save review notes'),
          1600
        )
      } finally {
        setDiffCommentBusy(false)
      }
    },
    [client, worktreeId, sync, diffCommentsRef, setDiffCommentBusy, showDiffComments, showToast]
  )
}
