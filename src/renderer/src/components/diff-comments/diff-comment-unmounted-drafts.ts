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
const unmountedDrafts = new Map<string, { draft: CarriedDiffCommentDraft; failedSave: boolean }[]>()
const draftListeners = new Map<string, Set<() => void>>()
// Each draft holds its file's lines, so only the most recently left diffs keep theirs.
const MAX_HELD_DIFFS = 50

function keepDraft(
  draftKey: string | undefined,
  draft: CarriedDiffCommentDraft | null,
  failedSave = false
): boolean {
  if (draftKey === undefined || !draft?.body.trim()) {
    return false
  }
  unmountedDrafts.set(draftKey, [...(unmountedDrafts.get(draftKey) ?? []), { draft, failedSave }])
  const [oldest] = unmountedDrafts.keys()
  if (unmountedDrafts.size > MAX_HELD_DIFFS) {
    unmountedDrafts.delete(oldest)
  }
  return true
}

/** Hands a draft over once, so no second view can show or submit it too. */
function takeDraft(draftKey: string, failedSaveOnly: boolean): CarriedDiffCommentDraft | undefined {
  const drafts = unmountedDrafts.get(draftKey) ?? []
  const index = drafts.findLastIndex(({ failedSave }) => failedSave || !failedSaveOnly)
  if (index === -1) {
    return undefined
  }
  const [taken] = drafts.splice(index, 1)
  if (drafts.length === 0) {
    unmountedDrafts.delete(draftKey)
  }
  return taken.draft
}

function unregisterDraftListener(draftKey: string, restore: () => void): void {
  const listeners = draftListeners.get(draftKey)
  if (!listeners) {
    return
  }
  listeners.delete(restore)
  if (listeners.size === 0) {
    draftListeners.delete(draftKey)
  }
}

function notifyDraftListeners(draftKey: string): void {
  const listeners = draftListeners.get(draftKey)
  if (!listeners) {
    return
  }
  for (const restore of listeners) {
    restore()
  }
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
  disposeDraftZone: (focusEditor?: boolean) => void
  scheduleReanchor: () => void
  syncDraftProtection: (node?: Element | null) => void
}): {
  keepUnmountedDraft: (draft: CarriedDiffCommentDraft, targetDraftKey: string | undefined) => void
  restoreUnmountedDraft: () => void
} {
  const {
    draftKey,
    editor,
    draftZoneRef,
    pendingDraftRef,
    inFlightSubmissionsRef,
    failedSubmitQueueRef,
    onCreateCommentRef,
    disposeDraftZone,
    scheduleReanchor,
    syncDraftProtection
  } = args
  const draftKeyRef = useRef(draftKey)
  const editorRef = useRef(editor)
  const heldKeyRef = useRef<string | undefined>(undefined)
  useEffect(() => {
    draftKeyRef.current = draftKey
    editorRef.current = editor
  }, [draftKey, editor])

  useEffect(() => {
    const inFlight = inFlightSubmissionsRef.current
    return () => {
      inFlight.clear()
    }
  }, [inFlightSubmissionsRef])

  const releaseHeldDrafts = useCallback((): void => {
    const key = heldKeyRef.current
    const open = draftZoneRef.current
    const failedQueue = failedSubmitQueueRef.current
    failedQueue.forEach(({ pending }) => keepDraft(key, pending))
    keepDraft(key, pendingDraftRef.current)
    // A note being saved is on its way already; only its failure brings the text back.
    keepDraft(key, open && !open.submitting ? snapshotDiffCommentDraft(open) : null)
    pendingDraftRef.current = null
    failedQueue.forEach(dismissQueuedDraftToast)
    failedQueue.length = 0
    disposeDraftZone()
    syncDraftProtection()
  }, [disposeDraftZone, draftZoneRef, failedSubmitQueueRef, pendingDraftRef, syncDraftProtection])

  useEffect(() => {
    // A key that is briefly missing during a refresh keeps the card open.
    if (draftKey === undefined) {
      return
    }
    if (heldKeyRef.current !== undefined && heldKeyRef.current !== draftKey) {
      releaseHeldDrafts()
    }
    heldKeyRef.current = draftKey
  }, [draftKey, releaseHeldDrafts])

  useEffect(() => releaseHeldDrafts, [releaseHeldDrafts])

  const restoreDraftForKey = useCallback(
    (key: string, failedSaveOnly: boolean): void => {
      if (draftZoneRef.current || pendingDraftRef.current) {
        return
      }
      const draft = takeDraft(key, failedSaveOnly)
      if (!draft) {
        return
      }
      const createComment = onCreateCommentRef.current ?? draft.createComment
      pendingDraftRef.current = { ...draft, createComment }
      syncDraftProtection()
      scheduleReanchor()
    },
    [draftZoneRef, onCreateCommentRef, pendingDraftRef, scheduleReanchor, syncDraftProtection]
  )

  useEffect(() => {
    if (!editor || draftKey === undefined) {
      return
    }
    restoreDraftForKey(draftKey, false)
    // Half-typed notes stay with their own split; only a failed save may move to another open one.
    const restore = (): void => restoreDraftForKey(draftKey, true)
    const listeners = draftListeners.get(draftKey) ?? new Set<() => void>()
    listeners.add(restore)
    draftListeners.set(draftKey, listeners)
    return () => unregisterDraftListener(draftKey, restore)
  }, [draftKey, editor, restoreDraftForKey])

  const keepUnmountedDraft = useCallback(
    (draft: CarriedDiffCommentDraft, targetDraftKey: string | undefined): void => {
      if (targetDraftKey !== undefined && keepDraft(targetDraftKey, draft, true)) {
        notifyDraftListeners(targetDraftKey)
      }
    },
    []
  )

  const restoreUnmountedDraft = useCallback((): void => {
    const key = draftKeyRef.current
    if (!editorRef.current || key === undefined) {
      return
    }
    restoreDraftForKey(key, true)
  }, [restoreDraftForKey])

  return { keepUnmountedDraft, restoreUnmountedDraft }
}
