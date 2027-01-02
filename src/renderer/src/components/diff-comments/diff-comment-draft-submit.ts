import { useCallback, type MutableRefObject } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import {
  snapshotDiffCommentDraft,
  type CarriedDiffCommentDraft,
  type DraftZoneEntry
} from './diff-comment-view-zone-entry'

export const FAILED_DRAFT_TOAST_ACTION_CLASS = 'orca-failed-draft-toast-action'

export type InFlightDiffCommentSubmission = {
  entry: DraftZoneEntry
  snapshot: CarriedDiffCommentDraft
}

export type QueuedDiffCommentDraft = {
  pending: CarriedDiffCommentDraft
  dismissToast?: () => void
}

export function dismissQueuedDraftToast(queued: QueuedDiffCommentDraft): void {
  queued.dismissToast?.()
}

function takeQueuedDraft(
  queue: QueuedDiffCommentDraft[],
  queued = queue[0]
): CarriedDiffCommentDraft | undefined {
  const index = queue.indexOf(queued)
  if (index === -1) {
    return undefined
  }
  queue.splice(index, 1)
  dismissQueuedDraftToast(queued)
  return queued.pending
}

/** Manages protected per-submission retry queuing when a failed submit is displaced by another draft. */
export function useFailedDiffCommentSubmitQueue(args: {
  unmountedRef: MutableRefObject<boolean>
  draftKeyRef: MutableRefObject<string | undefined>
  keepUnmountedDraft: (draft: CarriedDiffCommentDraft, targetDraftKey: string | undefined) => void
  restoreUnmountedDraft: () => void
  draftZoneRef: MutableRefObject<DraftZoneEntry | null>
  pendingDraftRef: MutableRefObject<CarriedDiffCommentDraft | null>
  failedSubmitQueueRef: MutableRefObject<QueuedDiffCommentDraft[]>
  reopenDraftRef: MutableRefObject<(pending: CarriedDiffCommentDraft) => boolean>
  syncDraftProtection: (node?: Element | null) => void
}): {
  promoteNextFailedSubmit: () => void
  restoreFailedSubmit: (
    pending: CarriedDiffCommentDraft,
    submittedDraftKey: string | undefined
  ) => void
} {
  const {
    unmountedRef,
    draftKeyRef,
    keepUnmountedDraft,
    restoreUnmountedDraft,
    draftZoneRef,
    pendingDraftRef,
    failedSubmitQueueRef,
    reopenDraftRef,
    syncDraftProtection
  } = args

  const promoteNextFailedSubmit = useCallback((): void => {
    if (unmountedRef.current || draftZoneRef.current || pendingDraftRef.current) {
      return
    }
    const next = takeQueuedDraft(failedSubmitQueueRef.current)
    if (!next) {
      restoreUnmountedDraft()
      syncDraftProtection()
      return
    }
    if (!reopenDraftRef.current(next)) {
      pendingDraftRef.current = next
    }
    syncDraftProtection()
  }, [
    draftZoneRef,
    failedSubmitQueueRef,
    pendingDraftRef,
    reopenDraftRef,
    restoreUnmountedDraft,
    syncDraftProtection,
    unmountedRef
  ])

  const restoreQueuedFailedSubmit = useCallback(
    (queued: QueuedDiffCommentDraft): void => {
      if (unmountedRef.current) {
        return
      }
      const current = draftZoneRef.current
      // Pending images have display markers in the textarea but no markdown in the snapshot yet.
      const displayed = current?.domNode.querySelector('textarea')?.value
      if (displayed !== undefined && displayed !== current?.body) {
        toast.info(
          translate(
            'components.native-chat.composer.waitingForUpload',
            'Waiting for upload to finish…'
          ),
          {
            id: 'diff-comment-waiting-for-upload',
            duration: 2000,
            className: FAILED_DRAFT_TOAST_ACTION_CLASS
          }
        )
        return
      }
      const pending = takeQueuedDraft(failedSubmitQueueRef.current, queued)
      if (!pending) {
        return
      }
      if (current && !current.submitting && current.body.trim().length > 0) {
        failedSubmitQueueRef.current.unshift({ pending: snapshotDiffCommentDraft(current) })
      }
      const previousPending = pendingDraftRef.current
      if (previousPending && previousPending.body.trim().length > 0) {
        failedSubmitQueueRef.current.unshift({ pending: previousPending })
      }
      pendingDraftRef.current = null
      if (!reopenDraftRef.current(pending)) {
        pendingDraftRef.current = pending
      }
      syncDraftProtection()
    },
    [
      draftZoneRef,
      failedSubmitQueueRef,
      pendingDraftRef,
      reopenDraftRef,
      syncDraftProtection,
      unmountedRef
    ]
  )

  const discardQueuedFailedSubmit = useCallback(
    (queued: QueuedDiffCommentDraft): void => {
      if (takeQueuedDraft(failedSubmitQueueRef.current, queued)) {
        syncDraftProtection()
      }
    },
    [failedSubmitQueueRef, syncDraftProtection]
  )

  const restoreFailedSubmit = useCallback(
    (pending: CarriedDiffCommentDraft, submittedDraftKey: string | undefined): void => {
      if (
        unmountedRef.current ||
        (submittedDraftKey !== undefined && submittedDraftKey !== draftKeyRef.current)
      ) {
        keepUnmountedDraft(pending, submittedDraftKey)
        return
      }
      if (draftZoneRef.current || pendingDraftRef.current) {
        const queued: QueuedDiffCommentDraft = { pending }
        failedSubmitQueueRef.current.push(queued)
        syncDraftProtection()
        queued.dismissToast = notifyDisplacedFailedDiffCommentSubmit({
          queued,
          onRestore: restoreQueuedFailedSubmit,
          onDiscard: discardQueuedFailedSubmit
        })
        return
      }
      if (!reopenDraftRef.current(pending)) {
        pendingDraftRef.current = pending
      }
      syncDraftProtection()
    },
    [
      discardQueuedFailedSubmit,
      draftKeyRef,
      draftZoneRef,
      failedSubmitQueueRef,
      keepUnmountedDraft,
      pendingDraftRef,
      reopenDraftRef,
      restoreQueuedFailedSubmit,
      syncDraftProtection,
      unmountedRef
    ]
  )

  return { promoteNextFailedSubmit, restoreFailedSubmit }
}

/** Refreshes the in-flight submission snapshot right before its card detaches so live edits and selection survive. */
export function captureDetachingDiffCommentSubmissions(
  inFlightSubmissions: Map<object, InFlightDiffCommentSubmission>,
  entry: DraftZoneEntry
): void {
  for (const submission of inFlightSubmissions.values()) {
    if (submission.entry !== entry) {
      continue
    }
    const live = snapshotDiffCommentDraft(entry)
    submission.snapshot = {
      ...live,
      body: live.body || submission.snapshot.body
    }
  }
}

/** Shows a recoverable toast when a failed comment submit is queued behind another active draft. */
function notifyDisplacedFailedDiffCommentSubmit(args: {
  queued: QueuedDiffCommentDraft
  onRestore: (queued: QueuedDiffCommentDraft) => void
  onDiscard: (queued: QueuedDiffCommentDraft) => void
}): () => void {
  // Sonner keeps dismissed toasts in history. Release both the snapshot and the editor callbacks.
  let actions: typeof args | null = args
  const release = (): void => {
    actions = null
  }
  const toastId = toast.error(
    translate(
      'auto.components.diff.comments.displacedFailedSubmit',
      'Failed to save comment on line {{line}}',
      { line: args.queued.pending.draft.lineNumber }
    ),
    {
      duration: 12_000,
      onDismiss: release,
      onAutoClose: release,
      className: FAILED_DRAFT_TOAST_ACTION_CLASS,
      action: {
        label: translate('auto.components.diff.comments.restoreDraft', 'Restore'),
        onClick: (event) => {
          // The queue dismisses the toast only when Restore can take the draft.
          event.preventDefault()
          actions?.onRestore(actions.queued)
        }
      },
      cancel: {
        label: translate('auto.components.diff.comments.discardDraft', 'Discard'),
        onClick: () => actions?.onDiscard(actions.queued)
      }
    }
  )
  return () => {
    if (actions) {
      release()
      toast.dismiss(toastId)
    }
  }
}

/** Runs an inline diff comment submit while keeping its live draft protected against parking across model swaps. */
export async function runProtectedDiffCommentSubmit(args: {
  entry: DraftZoneEntry
  draftKey: string | undefined
  lineNumber: number
  startLine?: number
  body: string
  createComment: DraftZoneEntry['createComment']
  inFlightSubmissions: Map<object, InFlightDiffCommentSubmission>
  editorDomNode: Element | null
  isCurrentEntry: () => boolean
  disposeDraftZone: (focusEditor?: boolean) => void
  onSubmitSettledSuccess: () => void
  restoreFailedSubmit: (
    pending: CarriedDiffCommentDraft,
    submittedDraftKey: string | undefined
  ) => void
  syncDraftProtection: (node?: Element | null) => void
}): Promise<boolean> {
  const {
    entry,
    draftKey,
    lineNumber,
    startLine,
    body,
    createComment,
    inFlightSubmissions,
    editorDomNode,
    isCurrentEntry,
    disposeDraftZone,
    onSubmitSettledSuccess,
    restoreFailedSubmit,
    syncDraftProtection
  } = args
  entry.submitting = true
  const submissionToken = {}
  const initialSnapshot = snapshotDiffCommentDraft(entry)
  const record: InFlightDiffCommentSubmission = {
    entry,
    snapshot: {
      ...initialSnapshot,
      body: initialSnapshot.body || body
    }
  }
  inFlightSubmissions.set(submissionToken, record)
  syncDraftProtection(editorDomNode)
  let succeeded = false
  try {
    const result = await createComment({
      lineNumber,
      startLine,
      body,
      selectedText: entry.selectedText
    })
    succeeded = result !== false
    return result
  } finally {
    if (isCurrentEntry()) {
      const live = snapshotDiffCommentDraft(entry)
      record.snapshot = {
        ...live,
        body: live.body || record.snapshot.body
      }
    }
    entry.submitting = false
    inFlightSubmissions.delete(submissionToken)
    if (succeeded) {
      if (isCurrentEntry()) {
        disposeDraftZone(entry.domNode.contains(document.activeElement))
      }
      onSubmitSettledSuccess()
    } else if (!isCurrentEntry()) {
      restoreFailedSubmit(record.snapshot, draftKey)
    }
    syncDraftProtection()
  }
}
