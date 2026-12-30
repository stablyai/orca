import { useCallback, useEffect, useRef, type RefObject } from 'react'
import type { editor as monacoEditor } from 'monaco-editor'
import {
  dismissQueuedDraftToast,
  type InFlightDiffCommentSubmission,
  type QueuedDiffCommentDraft
} from './diff-comment-draft-submit'
import {
  snapshotDiffCommentDraft,
  type CarriedDiffCommentDraft,
  type DraftZoneEntry
} from './diff-comment-view-zone-entry'

// Session memory, like unsent review text. A list, since two splits can leave notes on one diff.
const unmountedDrafts = new Map<string, CarriedDiffCommentDraft[]>()
// Each draft holds its file's lines, so only the most recently left diffs keep theirs.
const MAX_HELD_DIFFS = 50

function keepDraft(draftKey: string | undefined, draft: CarriedDiffCommentDraft | null): void {
  if (draftKey === undefined || !draft?.body.trim()) {
    return
  }
  unmountedDrafts.set(draftKey, [...(unmountedDrafts.get(draftKey) ?? []), draft])
  const [oldest] = unmountedDrafts.keys()
  if (unmountedDrafts.size > MAX_HELD_DIFFS) {
    unmountedDrafts.delete(oldest)
  }
}

/** Hands a draft over once, so no second view can show or submit it too. */
function takeDraft(draftKey: string): CarriedDiffCommentDraft | undefined {
  const drafts = unmountedDrafts.get(draftKey)
  const draft = drafts?.pop()
  if (drafts?.length === 0) {
    unmountedDrafts.delete(draftKey)
  }
  return draft
}

/**
 * Keeps the notes a leaving editor still holds and gives the last one to the next editor of that diff.
 * Call it above the effects that dispose the draft zone and schedule `pendingDraftRef`.
 */
export function useUnmountedDiffCommentDrafts(args: {
  draftKey: string | undefined
  /** Null while this view cannot show a draft; a kept one waits until it can. */
  editor: monacoEditor.ICodeEditor | null
  draftZoneRef: RefObject<DraftZoneEntry | null>
  pendingDraftRef: RefObject<CarriedDiffCommentDraft | null>
  inFlightSubmissionsRef: RefObject<Map<object, InFlightDiffCommentSubmission>>
  failedSubmitQueueRef: RefObject<QueuedDiffCommentDraft[]>
  onCreateCommentRef: RefObject<DraftZoneEntry['createComment'] | undefined>
}): (draft: CarriedDiffCommentDraft) => void {
  const {
    draftKey,
    editor,
    draftZoneRef,
    pendingDraftRef,
    inFlightSubmissionsRef,
    failedSubmitQueueRef,
    onCreateCommentRef
  } = args
  const draftKeyRef = useRef(draftKey)
  useEffect(() => {
    draftKeyRef.current = draftKey
  }, [draftKey])

  const keepHeldDrafts = useCallback((): void => {
    const open = draftZoneRef.current
    failedSubmitQueueRef.current.forEach(({ pending }) => keepDraft(draftKeyRef.current, pending))
    keepDraft(draftKeyRef.current, pendingDraftRef.current)
    // A note being saved is on its way already; only its failure brings the text back.
    keepDraft(draftKeyRef.current, open && !open.submitting ? snapshotDiffCommentDraft(open) : null)
  }, [draftZoneRef, failedSubmitQueueRef, pendingDraftRef])

  useEffect(() => {
    const inFlight = inFlightSubmissionsRef.current
    const failedQueue = failedSubmitQueueRef.current
    return () => {
      keepHeldDrafts()
      inFlight.clear()
      failedQueue.forEach(dismissQueuedDraftToast)
      failedQueue.length = 0
    }
  }, [failedSubmitQueueRef, inFlightSubmissionsRef, keepHeldDrafts])

  useEffect(() => {
    if (!editor || draftZoneRef.current || pendingDraftRef.current) {
      return
    }
    const draft = draftKeyRef.current === undefined ? undefined : takeDraft(draftKeyRef.current)
    if (draft) {
      const createComment = onCreateCommentRef.current ?? draft.createComment
      pendingDraftRef.current = { ...draft, createComment }
    }
  }, [draftZoneRef, editor, onCreateCommentRef, pendingDraftRef])

  return useCallback((draft) => keepDraft(draftKeyRef.current, draft), [])
}
