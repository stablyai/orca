import type { MobileSessionGroups } from '../../../session/mobile-session-groups'
import { useEffect, useCallback, useMemo, useRef, useState } from 'react'
import { formatDiffComments } from '#shared/file-review/diff-comments-format'
import { translate } from '../../../i18n/mobile-i18n'
import { useClipboardWriter } from '../../../platform/clipboard/clipboard'
import { interpretOrThrowRefusalMessage } from '../../../transport/rpc/rpc-refusal-message'
import type {
  SendRequestOptions,
  UnvalidatedRpcRequestPort
} from '../../../transport/rpc/unvalidated-rpc-request-port'
import { sessionWorktreeRecordRead } from '../../../worktree/catalog/session-worktree-record-operations'
import { sessionWorktreeNotesWrite } from './mobile-review-notes-operations'
import { triggerSelection, triggerError } from '../../../platform/haptics/haptics'
import {
  normalizeMobileDiffComments,
  removeDeliveredMobileDiffComments,
  removeMobileDiffComments,
  saveNewMobileDiffComment,
  sendableMobileDiffComments
} from './mobile-diff-comments'
import {
  createDeliveredDiffCommentMatcher,
  mergeDiffCommentMutation
} from '#shared/file-review/diff-comment-mutation'
import type { DiffCommentDeliverySnapshot } from '#shared/file-review/diff-comment-delivery-snapshot'
import {
  clearDeliveredReviewNotes,
  createReviewNotesSync,
  enqueueReviewNotesRequest,
  reviewNotesView,
  type PendingReviewNotesChange,
  type ReviewNotesSync
} from './mobile-review-notes-sync'
import type { DiffComment } from '#shared/file-review/diff-comment-types'
import type { DiffCommentActions, DiffNotesDelivery } from './mobile-review-comment-state'
import { useReviewNoteAnnouncement } from './use-review-note-announcement'
import { recomputeOn } from '../../../hooks/recompute-on'
import { loadErrorLine } from '../../../components/feedback/load-error-description'
import { lostWriteText, offlineRefusal } from '../../../query/offline-refusal'
import { isRecord } from '#shared/validation/record'
import { AiReviewNoteTagSchema } from '#shared/ai-review/ai-review-schema'

// Why: a queued request must not wait untimed for a reconnect and stall the notes behind it.
const NOTES_REQUEST_OPTIONS: SendRequestOptions = { failWhenDisconnected: true }
// Why: delivered notes must still clear after a reconnect, or they could be sent again.
const DELIVERED_CLEANUP_REQUEST_OPTIONS: SendRequestOptions = {}

function rawDiffCommentDeliverySnapshots(
  comments: readonly unknown[]
): DiffCommentDeliverySnapshot[] {
  return comments.flatMap((entry): DiffCommentDeliverySnapshot[] => {
    if (
      !isRecord(entry) ||
      typeof entry.id !== 'string' ||
      typeof entry.body !== 'string' ||
      typeof entry.filePath !== 'string' ||
      typeof entry.lineNumber !== 'number' ||
      !Number.isInteger(entry.lineNumber) ||
      entry.lineNumber < 0
    ) {
      return []
    }
    if (
      entry.startLine !== undefined &&
      (typeof entry.startLine !== 'number' ||
        !Number.isInteger(entry.startLine) ||
        entry.startLine <= 0)
    ) {
      return []
    }
    if (entry.selectedText !== undefined && typeof entry.selectedText !== 'string') {
      return []
    }
    if (entry.source !== undefined && entry.source !== 'diff' && entry.source !== 'markdown') {
      return []
    }
    if (
      entry.updatedAt !== undefined &&
      (typeof entry.updatedAt !== 'number' || !Number.isFinite(entry.updatedAt))
    ) {
      return []
    }
    const aiReview = AiReviewNoteTagSchema.safeParse(entry.aiReview).data
    return [
      {
        id: entry.id,
        body: entry.body,
        filePath: entry.filePath,
        lineNumber: entry.lineNumber,
        ...(entry.startLine !== undefined ? { startLine: entry.startLine } : {}),
        ...(entry.selectedText !== undefined ? { selectedText: entry.selectedText } : {}),
        ...(entry.source !== undefined ? { source: entry.source } : {}),
        ...(entry.updatedAt !== undefined ? { updatedAt: entry.updatedAt } : {}),
        ...(aiReview !== undefined ? { aiReview } : {})
      }
    ]
  })
}

async function clearDeliveredWorktreeNotes(
  client: UnvalidatedRpcRequestPort,
  worktreeId: string,
  snapshots: readonly DiffCommentDeliverySnapshot[],
  options: SendRequestOptions,
  onHostComments: (comments: DiffComment[]) => void
): Promise<DiffComment[] | undefined> {
  const errorFallback = translate(
    'session.useDiffComments.saveNotesFailed',
    'Failed to save review notes'
  )
  // Send only delivered snapshots so the host checks each note atomically and keeps concurrent edits.
  const response = await sessionWorktreeNotesWrite.request(
    client,
    {
      worktree: `id:${worktreeId}`,
      deliveredDiffCommentSnapshots: [...snapshots]
    },
    options
  )
  const saved = interpretOrThrowRefusalMessage(
    () => sessionWorktreeNotesWrite.interpret(response),
    errorFallback
  )
  if (!saved || !Array.isArray(saved.diffComments)) {
    return undefined
  }
  const hostComments = normalizeMobileDiffComments(saved.diffComments, worktreeId)
  // Match raw host entries before normalization so whitespace-only differences on a new host cannot trigger a fallback delete.
  if (
    !rawDiffCommentDeliverySnapshots(saved.diffComments).some(
      createDeliveredDiffCommentMatcher(snapshots)
    )
  ) {
    return hostComments
  }
  onHostComments(hostComments)
  const next = removeDeliveredMobileDiffComments(hostComments, snapshots)
  const fallbackResponse = await sessionWorktreeNotesWrite.request(
    client,
    {
      worktree: `id:${worktreeId}`,
      diffComments: next,
      diffCommentsBase: hostComments
    },
    // Never replay a stale base delete across a disconnect while desktop may have edited the note.
    { ...options, failWhenDisconnected: true }
  )
  const fallbackSaved = interpretOrThrowRefusalMessage(
    () => sessionWorktreeNotesWrite.interpret(fallbackResponse),
    errorFallback
  )
  return Array.isArray(fallbackSaved?.diffComments)
    ? normalizeMobileDiffComments(fallbackSaved.diffComments, worktreeId)
    : next
}

export function useMobileSessionDiffComments(
  scope: Pick<MobileSessionGroups, 'route' | 'connection' | 'tabState' | 'diffNotes' | 'feedback'>
) {
  const { worktreeId, isFloatingWorkspaceRoute } = scope.route
  const { activeSessionTabIdRef } = scope.tabState
  const { client, connState } = scope.connection
  const {
    setDiffComments,
    diffCommentsRef,
    diffCommentBusy,
    setDiffCommentBusy,
    setPendingDiffNotesDelivery
  } = scope.diffNotes
  const { showToast } = scope.feedback
  const clipboard = useClipboardWriter()
  const { noteAnnouncement, announceNoteAdded } = useReviewNoteAnnouncement(
    activeSessionTabIdRef,
    showToast
  )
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

  // Shows `next` at once, then the host's merged list, which it resolves with; on failure drops only this change.
  const saveDiffComments = useCallback(
    async (next: DiffComment[]): Promise<DiffComment[]> => {
      const sync = notesSync
      const save: PendingReviewNotesChange = {
        kind: 'mutation',
        base: diffCommentsRef.current,
        next
      }
      sync.pending = [...sync.pending, save]
      showDiffComments(sync)
      try {
        await enqueueReviewNotesRequest(sync, async () => {
          if (!client || connState !== 'connected') {
            throw new Error(offlineRefusal())
          }
          // Why: send the host's list plus only this change; an older host stores the list whole.
          const base = sync.host
          const rebased = mergeDiffCommentMutation(save.base, base, save.next)
          const response = await sessionWorktreeNotesWrite.request(
            client,
            {
              worktree: `id:${worktreeId}`,
              diffComments: [...rebased],
              diffCommentsBase: [...base]
            },
            NOTES_REQUEST_OPTIONS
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
        return sync.host
      } catch (err) {
        sync.pending = sync.pending.filter((pending) => pending !== save)
        showDiffComments(sync)
        throw err
      }
    },
    [client, connState, worktreeId, diffCommentsRef, notesSync, showDiffComments]
  )

  const withBusy = useCallback(
    async <T>(sync: ReviewNotesSync, run: () => Promise<T>): Promise<T> => {
      sync.busyCount += 1
      if (sync.active) {
        setDiffCommentBusy(true)
      }
      try {
        return await run()
      } finally {
        sync.busyCount = Math.max(0, sync.busyCount - 1)
        if (sync.active) {
          setDiffCommentBusy(sync.busyCount > 0)
        }
      }
    },
    [setDiffCommentBusy]
  )

  useEffect(() => {
    notesSync.active = true
    setDiffCommentBusy(notesSync.busyCount > 0)
    return () => {
      notesSync.active = false
    }
  }, [notesSync, setDiffCommentBusy])

  useEffect(() => {
    // Catch at the fire-and-forget mount caller; the loader itself still rejects.
    void loadDiffComments().catch(() => undefined)
  }, [loadDiffComments])

  const addDiffCommentForFile = useCallback(
    async (...[note, readLine]: Parameters<DiffCommentActions['onAdd']>): Promise<boolean> => {
      if (diffCommentBusy) {
        return false
      }
      const sync = notesSync
      const sourceTab = activeSessionTabIdRef.current
      return withBusy(sync, async () => {
        triggerSelection()
        try {
          if (connState !== 'connected') {
            throw new Error(offlineRefusal())
          }
          const lineNumber = await readLine()
          if (lineNumber === null) {
            return false
          }
          const saved = await saveNewMobileDiffComment(
            diffCommentsRef.current,
            { ...note, lineNumber, worktreeId, createdAt: Date.now() },
            (next) => saveDiffComments(next)
          )
          if (!saved) {
            return false
          }
          announceNoteAdded(sourceTab, () => sync.active)
          return true
        } catch (err) {
          triggerError()
          showToast(
            lostWriteText(err) ??
              (err instanceof Error
                ? loadErrorLine(err, translate)
                : translate('session.useDiffComments.saveNoteFailed', 'Failed to save note')),
            1600
          )
          return false
        }
      })
    },
    [
      activeSessionTabIdRef,
      announceNoteAdded,
      connState,
      diffCommentBusy,
      notesSync,
      saveDiffComments,
      showToast,
      withBusy,
      worktreeId
    ]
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
      const sync = notesSync
      await withBusy(sync, async () => {
        triggerSelection()
        try {
          await saveDiffComments(next)
        } catch (err) {
          triggerError()
          showToast(
            lostWriteText(err) ??
              (err instanceof Error
                ? loadErrorLine(err, translate)
                : translate('session.useDiffComments.deleteNoteFailed', 'Failed to delete note')),
            1600
          )
        }
      })
    },
    [diffCommentBusy, notesSync, saveDiffComments, showToast, withBusy]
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
      if (!worktreeId || isFloatingWorkspaceRoute || delivered.length === 0) {
        return
      }
      const sync = notesSync
      try {
        await clearDeliveredReviewNotes({
          sync,
          delivered,
          currentComments: () => reviewNotesView(sync),
          show: () => showDiffComments(sync),
          clearOnHost: (snapshots, onHostComments) =>
            withBusy(sync, () => {
              if (!client) {
                throw new Error(offlineRefusal())
              }
              return clearDeliveredWorktreeNotes(
                client,
                worktreeId,
                snapshots,
                DELIVERED_CLEANUP_REQUEST_OPTIONS,
                onHostComments
              )
            })
        })
      } catch {
        // clearDeliveredReviewNotes already restored the delivered notes; say they were still delivered.
        const message = "Notes sent, but they're still in the list."
        showToast(translate('session.useDiffComments.sentNotesStillListed', message), 1600)
      }
    },
    [client, isFloatingWorkspaceRoute, notesSync, showDiffComments, showToast, withBusy, worktreeId]
  )
  return {
    loadDiffComments,
    addDiffCommentForFile,
    deleteDiffCommentForFile,
    copyDiffCommentsToClipboard,
    sendDiffCommentsToAgent,
    sendingDiffCommentIds,
    sendDiffNotesToNewAgent,
    clearDeliveredDiffComments,
    noteAnnouncement
  }
}
