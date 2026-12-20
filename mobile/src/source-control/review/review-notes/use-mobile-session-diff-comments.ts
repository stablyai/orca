import { useEffect, useCallback, useMemo, useRef, useState } from 'react'
import { formatDiffComments } from '../../../../../src/shared/file-review/diff-comments-format'
import { translate } from '../../../i18n/mobile-i18n'
import { useAccessibilityAnnouncer } from '../../../platform/accessibility/accessibility-announcer'
import { useClipboardWriter } from '../../../platform/clipboard/clipboard'
import { interpretOrThrowRefusalMessage } from '../../../transport/rpc/rpc-refusal-message'
import type { SendRequestOptions } from '../../../transport/rpc/unvalidated-rpc-request-port'
import { sessionWorktreeRecordRead } from '../../../worktree/catalog/session-worktree-record-operations'
import { sessionWorktreeNotesWrite } from './mobile-review-notes-operations'
import { triggerSelection, triggerError } from '../../../platform/haptics/haptics'
import {
  addMobileDiffComment,
  normalizeMobileDiffComments,
  removeDeliveredMobileDiffComments,
  removeMobileDiffComments,
  sendableMobileDiffComments
} from './mobile-diff-comments'
import { mergeDiffCommentMutation } from '../../../../../src/shared/file-review/diff-comment-mutation'
import {
  createReviewNotesSync,
  enqueueReviewNotesRequest,
  reviewNotesView,
  type ReviewNotesSync
} from './mobile-review-notes-sync'
import type { DiffComment } from '../../../../../src/shared/file-review/diff-comment-types'
import type { DiffNotesDelivery } from './mobile-review-comment-state'
import type { MobileSessionDocumentReadersModel } from '../../../files/session-documents/use-mobile-session-document-readers'
import { recomputeOn } from '../../../hooks/recompute-on'

// Why: a queued request must not wait untimed for a reconnect and stall the notes behind it.
const NOTES_REQUEST_OPTIONS: SendRequestOptions = { failWhenDisconnected: true }
// Why: delivered notes must still clear after a reconnect, or they could be sent again.
const DELIVERED_CLEANUP_REQUEST_OPTIONS: SendRequestOptions = {}

export function useMobileSessionDiffComments(scope: MobileSessionDocumentReadersModel) {
  const {
    worktreeId,
    activeSessionTabIdRef,
    isFloatingWorkspaceRoute,
    client,
    connState,
    setDiffComments,
    diffCommentsRef,
    diffCommentBusy,
    setDiffCommentBusy,
    setPendingDiffNotesDelivery,
    showToast
  } = scope
  const clipboard = useClipboardWriter()
  const announce = useAccessibilityAnnouncer()
  // Hold notes until prompt-delivery reply, beyond the create lock, so resend cannot launch another agent with the same notes.
  const sendingDiffCommentIdsRef = useRef<ReadonlySet<string>>(new Set())
  const [sendingDiffCommentIds, setSendingDiffCommentIds] = useState<ReadonlySet<string>>(
    sendingDiffCommentIdsRef.current
  )
  // Why: a reply or failure for another workspace or connection must not touch these notes.
  const notesSync = useMemo(
    () => recomputeOn([client, worktreeId], () => createReviewNotesSync()),
    [client, worktreeId]
  )
  const showDiffComments = useCallback(
    (sync: ReviewNotesSync): void => {
      if (!sync.active) {
        return
      }
      const comments = reviewNotesView(sync)
      // Why: a second tap in the same frame must build on this list, not the last rendered one.
      diffCommentsRef.current = comments
      setDiffComments(comments)
    },
    [diffCommentsRef, setDiffComments]
  )

  const loadDiffComments = useCallback((): Promise<void> => {
    const sync = notesSync
    return enqueueReviewNotesRequest(sync, async () => {
      if (!client || connState !== 'connected' || !worktreeId || isFloatingWorkspaceRoute) {
        sync.host = []
        showDiffComments(sync)
        return
      }
      const response = sessionWorktreeRecordRead.interpret(
        await sessionWorktreeRecordRead.request(
          client,
          { worktree: `id:${worktreeId}` },
          NOTES_REQUEST_OPTIONS
        )
      )
      if (response.accepted) {
        sync.host = normalizeMobileDiffComments(response.value?.diffComments, worktreeId)
        showDiffComments(sync)
      }
    })
  }, [client, connState, worktreeId, isFloatingWorkspaceRoute, notesSync, showDiffComments])

  // Shows `next` at once, then the host's merged list; on failure drops only this change.
  const saveDiffComments = useCallback(
    async (
      next: DiffComment[],
      options: SendRequestOptions = NOTES_REQUEST_OPTIONS,
      delivered?: readonly DiffComment[]
    ) => {
      const sync = notesSync
      const save = { base: diffCommentsRef.current, next }
      sync.pending = [...sync.pending, save]
      showDiffComments(sync)
      try {
        await enqueueReviewNotesRequest(sync, async () => {
          if (!client || connState !== 'connected') {
            throw new Error(translate('common.waitingForHost', 'Waiting for host…'))
          }
          // Why: send the host's list plus only this change; an older host stores the list whole.
          const base = sync.host
          const rebased = mergeDiffCommentMutation(save.base, base, save.next)
          const response = await sessionWorktreeNotesWrite.request(
            client,
            {
              worktree: `id:${worktreeId}`,
              diffComments: [...rebased],
              diffCommentsBase: [...base],
              // Lets the host also clear a delivered finding handed over to a new id; older hosts ignore it.
              ...(delivered ? { deliveredDiffCommentSnapshots: [...delivered] } : {})
            },
            options
          )
          const saved = interpretOrThrowRefusalMessage(
            () => sessionWorktreeNotesWrite.interpret(response),
            translate('session.useDiffComments.saveNotesFailed', 'Failed to save review notes')
          )
          sync.pending = sync.pending.filter((pending) => pending !== save)
          sync.host =
            saved?.diffComments !== undefined
              ? normalizeMobileDiffComments(saved.diffComments, worktreeId)
              : rebased
          showDiffComments(sync)
        })
      } catch (err) {
        sync.pending = sync.pending.filter((pending) => pending !== save)
        showDiffComments(sync)
        throw err
      }
    },
    [client, connState, worktreeId, diffCommentsRef, notesSync, showDiffComments]
  )

  useEffect(() => {
    notesSync.active = true
    return () => {
      notesSync.active = false
    }
  }, [notesSync])

  useEffect(() => {
    // Catch at the fire-and-forget mount caller; the recording adapter still needs the loader’s rejection.
    void loadDiffComments().catch(() => undefined)
  }, [loadDiffComments])

  const addDiffCommentForFile = useCallback(
    async (
      filePath: string,
      lineNumber: number,
      body: string,
      onUnspoken: (message: string) => void
    ): Promise<boolean> => {
      if (diffCommentBusy) {
        return false
      }
      const nextId = `mobile-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
      const result = addMobileDiffComment(diffCommentsRef.current, {
        id: nextId,
        worktreeId,
        filePath,
        lineNumber,
        body,
        createdAt: Date.now()
      })
      if (!result.comment) {
        return false
      }
      const sourceTab = activeSessionTabIdRef.current
      setDiffCommentBusy(true)
      triggerSelection()
      try {
        await saveDiffComments(result.comments)
        const message = translate('session.useDiffComments.noteAdded', 'Note added')
        if (sourceTab !== activeSessionTabIdRef.current) {
          showToast(message)
        } else {
          void announce(message).then((spoken) => {
            if (!spoken && activeSessionTabIdRef.current === sourceTab) {
              onUnspoken(message)
            }
          })
        }
        return true
      } catch (err) {
        triggerError()
        showToast(
          err instanceof Error
            ? err.message
            : translate('session.useDiffComments.saveNoteFailed', 'Failed to save note'),
          1600
        )
        return false
      } finally {
        setDiffCommentBusy(false)
      }
    },
    [activeSessionTabIdRef, announce, diffCommentBusy, saveDiffComments, showToast, worktreeId]
  )

  const deleteDiffCommentForFile = useCallback(
    async (commentId: string): Promise<void> => {
      if (diffCommentBusy) {
        return
      }
      const previous = diffCommentsRef.current
      const next = removeMobileDiffComments(previous, new Set([commentId]))
      if (next.length === previous.length) {
        return
      }
      setDiffCommentBusy(true)
      triggerSelection()
      try {
        await saveDiffComments(next)
      } catch (err) {
        triggerError()
        showToast(
          err instanceof Error
            ? err.message
            : translate('session.useDiffComments.deleteNoteFailed', 'Failed to delete note'),
          1600
        )
      } finally {
        setDiffCommentBusy(false)
      }
    },
    [diffCommentBusy, saveDiffComments, showToast]
  )

  const copyDiffCommentsToClipboard = useCallback(async (): Promise<boolean> => {
    const comments = diffCommentsRef.current
    if (comments.length === 0) {
      return false
    }
    try {
      await clipboard.writeText(formatDiffComments(comments))
      return true
    } catch {
      triggerError()
      showToast(translate('session.useDiffComments.copyNotesFailed', "Couldn't copy notes"), 1600)
      return false
    }
  }, [clipboard, showToast])

  const sendDiffCommentsToAgent = useCallback((): void => {
    const comments = sendableMobileDiffComments(
      diffCommentsRef.current,
      sendingDiffCommentIdsRef.current
    )
    if (comments.length === 0) {
      return
    }
    setPendingDiffNotesDelivery({
      comments: [...comments],
      prompt: formatDiffComments(comments)
    })
  }, [])

  const sendDiffNotesToNewAgent = useCallback(
    async (delivery: DiffNotesDelivery, launch: () => Promise<void>): Promise<void> => {
      const ids = delivery.comments.map((comment) => comment.id)
      if (ids.some((id) => sendingDiffCommentIdsRef.current.has(id))) {
        return
      }
      const setSending = (next: ReadonlySet<string>): void => {
        sendingDiffCommentIdsRef.current = next
        setSendingDiffCommentIds(next)
      }
      setSending(new Set([...sendingDiffCommentIdsRef.current, ...ids]))
      try {
        await launch()
      } finally {
        const next = new Set(sendingDiffCommentIdsRef.current)
        for (const id of ids) {
          next.delete(id)
        }
        setSending(next)
      }
    },
    []
  )

  const clearDeliveredDiffComments = useCallback(
    async (delivered: readonly DiffComment[]): Promise<void> => {
      // Nothing here may match when a rerun handed the note over; the host still clears it then.
      if (delivered.length === 0) {
        return
      }
      const next = removeDeliveredMobileDiffComments(diffCommentsRef.current, delivered)
      setDiffCommentBusy(true)
      // saveDiffComments already restored the delivered notes on failure.
      await saveDiffComments(next, DELIVERED_CLEANUP_REQUEST_OPTIONS, delivered).catch(() => {})
      setDiffCommentBusy(false)
    },
    [saveDiffComments]
  )
  return {
    loadDiffComments,
    addDiffCommentForFile,
    deleteDiffCommentForFile,
    copyDiffCommentsToClipboard,
    sendDiffCommentsToAgent,
    sendingDiffCommentIds,
    sendDiffNotesToNewAgent,
    clearDeliveredDiffComments
  }
}

export type MobileSessionDiffCommentsModel = MobileSessionDocumentReadersModel &
  ReturnType<typeof useMobileSessionDiffComments>
