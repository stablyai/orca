import type { AppState } from '@/store/types'
import { useOwnedDiffComments } from '../../../diff-comments/use-diff-comment-owner'
import { useCallback, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { formatDiffComments } from '../../../../../../shared/file-review/diff-comments-format'
import { describeClipboardWriteFailure } from '@/lib/clipboard/clipboard-write-failure'
import { SupersededClipboardWriteError } from '../../../../../../shared/clipboard/clipboard-text'
import { useVisibleWorktreeDiffComments } from '../../../diff-comments/use-visible-worktree-diff-comments'
import {
  countPendingDiffCommentsClear,
  formatPendingDiffCommentsClearDescription,
  resolvePendingDiffCommentsClear,
  type PendingDiffCommentsClear
} from './diff-comments-clear-dialog-state'
import { useCopyFeedbackState } from './copy-feedback'
import { runWithFinally } from '@/lib/run-with-finally'
import { lazyWorktreeHostFoldsUnicodeSpellings } from '@/runtime/hosts/platform/worktree-host-folds-unicode-spellings'
import { countPathSpellings } from '../../../../../../shared/git/status/git-path-decoration'
import {
  dismissClearNotesFailedToast,
  showClearNotesFailedToast
} from '@/store/slices/diff-comments/clear-notes-failed-toast'

export function useSourceControlDiffCommentNotes({
  activeWorktreeId,
  deleteDiffCommentsByIds
}: {
  activeWorktreeId: string | null
  deleteDiffCommentsByIds: AppState['deleteDiffCommentsByIds']
}) {
  const t = useTranslate()
  const { comments: diffCommentsForActive } = useVisibleWorktreeDiffComments(
    activeWorktreeId,
    'selection'
  )
  const diffCommentCount = diffCommentsForActive.length
  // Index counts once so each row need not refilter every comment.
  const getDiffCommentCount = useMemo(
    () =>
      countPathSpellings(
        diffCommentsForActive.map((c) => c.filePath),
        lazyWorktreeHostFoldsUnicodeSpellings(activeWorktreeId)
      ),
    [activeWorktreeId, diffCommentsForActive]
  )
  const diffCommentsPrompt = useMemo(
    () => formatDiffComments(diffCommentsForActive),
    [diffCommentsForActive]
  )
  const [diffCommentsExpanded, setDiffCommentsExpanded] = useState(false)
  const [diffCommentsCopied, showDiffCommentsCopied] = useCopyFeedbackState(false)
  const [pendingDiffCommentsClear, setPendingDiffCommentsClear] =
    useState<PendingDiffCommentsClear | null>(null)
  const [isClearingDiffComments, setIsClearingDiffComments] = useState(false)
  // Reset during render so workspace switches cannot paint the old confirmation.
  const [notesWorktreeId, setNotesWorktreeId] = useState(activeWorktreeId)
  if (notesWorktreeId !== activeWorktreeId) {
    setNotesWorktreeId(activeWorktreeId)
    setPendingDiffCommentsClear(null)
    setIsClearingDiffComments(false)
  }
  const handleCopyDiffComments = useCallback(async (): Promise<void> => {
    if (diffCommentsForActive.length === 0) {
      return
    }
    try {
      await window.api.ui.writeClipboardText(diffCommentsPrompt)
      showDiffCommentsCopied(true)
    } catch (error) {
      // A newer copy took the clipboard, so this write was abandoned rather than lost.
      if (error instanceof SupersededClipboardWriteError) {
        return
      }
      // Report rejected writes (sender/size guards) so failed copies cannot look successful until paste.
      toast.error(
        translate(
          'auto.components.right.sidebar.SourceControl.diffCommentNotesCopyFailed',
          'Failed to copy notes'
        ),
        { description: describeClipboardWriteFailure(error) }
      )
    }
  }, [diffCommentsForActive, diffCommentsPrompt, showDiffCommentsCopied])

  // Count the captured notes on the captured copy, whichever twin is selected now; a copy gone since opening keeps its count so confirming reports the failure.
  const ownedComments = useOwnedDiffComments(pendingDiffCommentsClear?.owner ?? null)
  const pendingDiffCommentsClearCount = useMemo(
    () =>
      countPendingDiffCommentsClear(
        pendingDiffCommentsClear,
        activeWorktreeId,
        ownedComments ?? null
      ),
    [activeWorktreeId, ownedComments, pendingDiffCommentsClear]
  )

  const resolvedPendingDiffCommentsClear = resolvePendingDiffCommentsClear({
    activeWorktreeId,
    isClearing: isClearingDiffComments,
    pending: pendingDiffCommentsClear,
    pendingCount: pendingDiffCommentsClearCount
  })
  if (resolvedPendingDiffCommentsClear !== pendingDiffCommentsClear) {
    // Clear impossible local confirmations before children see a stale dialog.
    setPendingDiffCommentsClear(resolvedPendingDiffCommentsClear)
  }

  const pendingDiffCommentsClearDescription = formatPendingDiffCommentsClearDescription(
    resolvedPendingDiffCommentsClear,
    t
  )

  const handleConfirmDiffCommentsClear = useCallback(async (): Promise<void> => {
    const pending = resolvedPendingDiffCommentsClear
    if (!pending || isClearingDiffComments || pending.worktreeId !== activeWorktreeId) {
      return
    }
    if (pendingDiffCommentsClearCount === 0) {
      setPendingDiffCommentsClear(null)
      return
    }
    setIsClearingDiffComments(true)
    await runWithFinally(
      async () => {
        const ok = await deleteDiffCommentsByIds(pending.owner, pending.ids)
        if (ok) {
          dismissClearNotesFailedToast()
          setPendingDiffCommentsClear(null)
        } else {
          showClearNotesFailedToast()
        }
      },
      () => {
        setIsClearingDiffComments(false)
      }
    )
  }, [
    activeWorktreeId,
    deleteDiffCommentsByIds,
    isClearingDiffComments,
    resolvedPendingDiffCommentsClear,
    pendingDiffCommentsClearCount
  ])

  return {
    diffCommentCount,
    getDiffCommentCount,
    diffCommentsCopied,
    diffCommentsExpanded,
    diffCommentsForActive,
    handleConfirmDiffCommentsClear,
    handleCopyDiffComments,
    isClearingDiffComments,
    pendingDiffCommentsClearCount,
    pendingDiffCommentsClearDescription,
    resolvedPendingDiffCommentsClear,
    setDiffCommentsExpanded,
    setPendingDiffCommentsClear
  }
}
