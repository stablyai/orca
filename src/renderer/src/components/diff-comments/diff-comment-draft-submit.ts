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
  toastId?: string | number
}

export function dismissQueuedDraftToast({ toastId }: QueuedDiffCommentDraft): void {
  if (toastId !== undefined) {
    toast.dismiss(toastId)
  }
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
  draftZoneRef: MutableRefObject<DraftZoneEntry | null>
  pendingDraftRef: MutableRefObject<CarriedDiffCommentDraft | null>
  failedSubmitQueueRef: MutableRefObject<QueuedDiffCommentDraft[]>
  reopenDraftRef: MutableRefObject<(pending: CarriedDiffCommentDraft) => boolean>
  syncDraftProtection: (node?: Element | null) => void
}): {
  promoteNextFailedSubmit: () => void
  restoreFailedSubmit: (pending: CarriedDiffCommentDraft) => void
} {
  const {
    unmountedRef,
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
    syncDraftProtection,
    unmountedRef
  ])

  const restoreQueuedFailedSubmit = useCallback(
    (queued: QueuedDiffCommentDraft): void => {
      if (unmountedRef.current) {
        return
      }
      const pending = takeQueuedDraft(failedSubmitQueueRef.current, queued)
      if (!pending) {
        return
      }
      const current = draftZoneRef.current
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
    (pending: CarriedDiffCommentDraft): void => {
      if (unmountedRef.current) {
        return
      }
      if (draftZoneRef.current || pendingDraftRef.current) {
        const queued: QueuedDiffCommentDraft = { pending }
        failedSubmitQueueRef.current.push(queued)
        syncDraftProtection()
        queued.toastId = notifyDisplacedFailedDiffCommentSubmit({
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
      draftZoneRef,
      failedSubmitQueueRef,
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
export function notifyDisplacedFailedDiffCommentSubmit(args: {
  queued: QueuedDiffCommentDraft
  onRestore: (queued: QueuedDiffCommentDraft) => void
  onDiscard: (queued: QueuedDiffCommentDraft) => void
}): string | number {
  const { queued, onRestore, onDiscard } = args
  return toast.error(
    translate(
      'auto.components.diff.comments.displacedFailedSubmit',
      'Failed to save comment on line {{line}}',
      { line: queued.pending.draft.lineNumber }
    ),
    {
      duration: 12_000,
      classNames: {
        actionButton: FAILED_DRAFT_TOAST_ACTION_CLASS,
        cancelButton: FAILED_DRAFT_TOAST_ACTION_CLASS
      },
      action: {
        label: translate('auto.components.diff.comments.restoreDraft', 'Restore'),
        onClick: () => onRestore(queued)
      },
      cancel: {
        label: translate('auto.components.diff.comments.discardDraft', 'Discard'),
        onClick: () => onDiscard(queued)
      }
    }
  )
}

/** Runs an inline diff comment submit while keeping its live draft protected against parking across model swaps. */
export async function runProtectedDiffCommentSubmit(args: {
  entry: DraftZoneEntry
  lineNumber: number
  startLine?: number
  body: string
  createComment: (payload: {
    lineNumber: number
    startLine?: number
    body: string
  }) => Promise<boolean>
  inFlightSubmissions: Map<object, InFlightDiffCommentSubmission>
  editorDomNode: Element | null
  isCurrentEntry: () => boolean
  disposeDraftZone: (focusEditor?: boolean) => void
  onSubmitSettledSuccess: () => void
  restoreFailedSubmit: (pending: CarriedDiffCommentDraft) => void
  syncDraftProtection: (node?: Element | null) => void
}): Promise<boolean> {
  const {
    entry,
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
    const result = await createComment({ lineNumber, startLine, body })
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
      restoreFailedSubmit(record.snapshot)
    }
    syncDraftProtection()
  }
}
