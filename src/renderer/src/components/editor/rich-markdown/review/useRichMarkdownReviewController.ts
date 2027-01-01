import { useOwnedDiffCommentTarget } from '../../../diff-comments/use-diff-comment-owner'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { MutableRefObject } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { Editor } from '@tiptap/react'
import type { AppState } from '@/store/types'
import { richMarkdownAnnotationHighlightPluginKey } from './rich-markdown-annotation-highlight'
import { updateRichMarkdownAnnotationHighlightsAfterSubmit } from './rich-markdown-annotation-submit-highlights'
import {
  clampRichMarkdownAnnotationTarget,
  getRichMarkdownAnnotationTarget,
  hasRichMarkdownCommentForRange,
  type RichMarkdownAnnotationTarget,
  type RichMarkdownSelectionPointerAnchor
} from './rich-markdown-review-annotations'
import { useUnmountedRichMarkdownNote } from './rich-markdown-unmounted-notes'
import { shouldExpandRichMarkdownReviewRail } from './rich-markdown-review-note-layout'
import { flushPendingProseMirrorSelection } from './rich-markdown-selection-flush'
import { useRichMarkdownReviewData } from './useRichMarkdownReviewData'
import { useRichMarkdownReviewCopyFeedback } from './useRichMarkdownReviewCopyFeedback'
import { useRichMarkdownReviewRailController } from './useRichMarkdownReviewRailController'
import type { DiffComment } from '#shared/file-review/diff-comment-types'
import type { WorkspaceResource } from '@/lib/workspace/ownership/workspace-copy-owner'

type UseRichMarkdownReviewControllerOptions = {
  addDiffComment: AppState['addDiffComment']
  allDiffComments: DiffComment[] | undefined
  content: string
  editorRef: MutableRefObject<Editor | null>
  filePath: string
  markdownAnnotationFilePath?: string
  markdownAnnotationsEnabled: boolean
  markdownReviewContent: string
  markdownSourceLineOffset: number
  rootRef: MutableRefObject<HTMLDivElement | null>
  scrollContainerRef: MutableRefObject<HTMLDivElement | null>
  noteSource: WorkspaceResource
  /** The view's key and the copy its notes belong to, so a kept note waits for that view of that copy. */
  viewKey: string
  worktreeId: string
  worktreeRoot: string | null
}

function useRichMarkdownAnnotationTargetSync({
  annotationPopoverRef,
  canAnnotateRichMarkdownRef,
  markdownCommentsRef,
  markdownSourceLineOffsetRef,
  rootRef,
  scrollContainerRef
}: {
  annotationPopoverRef: MutableRefObject<RichMarkdownAnnotationTarget | null>
  canAnnotateRichMarkdownRef: MutableRefObject<boolean>
  markdownCommentsRef: MutableRefObject<DiffComment[]>
  markdownSourceLineOffsetRef: MutableRefObject<number>
  rootRef: MutableRefObject<HTMLDivElement | null>
  scrollContainerRef: MutableRefObject<HTMLDivElement | null>
}) {
  const [annotationTarget, setAnnotationTarget] = useState<RichMarkdownAnnotationTarget | null>(
    null
  )
  const annotationTargetFrameRef = useRef<number | null>(null)
  const pointerSelectingRef = useRef(false)
  const pointerAnchorRef = useRef<RichMarkdownSelectionPointerAnchor | null>(null)
  const pointerSettleTimerRef = useRef<number | null>(null)

  const clearAnnotationTarget = useCallback((): void => {
    cancelFrame(annotationTargetFrameRef)
    clearTimer(pointerSettleTimerRef)
    pointerSelectingRef.current = false
    pointerAnchorRef.current = null
    setAnnotationTarget(null)
  }, [])

  const syncAnnotationTarget = useCallback(
    (editor: Editor): void => {
      if (pointerSelectingRef.current || pointerSettleTimerRef.current !== null) {
        return
      }
      cancelFrame(annotationTargetFrameRef)
      annotationTargetFrameRef.current = window.requestAnimationFrame(() => {
        annotationTargetFrameRef.current = null
        if (pointerSelectingRef.current || pointerSettleTimerRef.current !== null) {
          return
        }
        const root = rootRef.current
        if (!root || annotationPopoverRef.current || !canAnnotateRichMarkdownRef.current) {
          setAnnotationTarget(null)
          return
        }
        const target = getRichMarkdownAnnotationTarget(
          editor,
          root,
          scrollContainerRef.current,
          pointerAnchorRef.current
        )
        const hasExistingComment =
          target &&
          hasRichMarkdownCommentForRange(
            markdownCommentsRef.current,
            target,
            markdownSourceLineOffsetRef.current
          )
        setAnnotationTarget(hasExistingComment ? null : target)
      })
    },
    [
      annotationPopoverRef,
      canAnnotateRichMarkdownRef,
      markdownCommentsRef,
      markdownSourceLineOffsetRef,
      rootRef,
      scrollContainerRef
    ]
  )

  const beginPointerSelection = useCallback((): void => {
    pointerSelectingRef.current = true
    pointerAnchorRef.current = null
    clearTimer(pointerSettleTimerRef)
    cancelFrame(annotationTargetFrameRef)
    setAnnotationTarget(null)
  }, [])

  const finishPointerSelection = useCallback(
    (
      editor: Editor,
      anchor: RichMarkdownSelectionPointerAnchor | null,
      settleDelayMs = 0
    ): void => {
      if (!pointerSelectingRef.current) {
        return
      }
      pointerSelectingRef.current = false
      pointerAnchorRef.current = anchor
      clearTimer(pointerSettleTimerRef)
      if (settleDelayMs > 0) {
        pointerSettleTimerRef.current = window.setTimeout(() => {
          pointerSettleTimerRef.current = null
          syncAnnotationTarget(editor)
        }, settleDelayMs)
        return
      }
      syncAnnotationTarget(editor)
    },
    [syncAnnotationTarget]
  )

  useEffect(
    () => () => {
      cancelFrame(annotationTargetFrameRef)
      clearTimer(pointerSettleTimerRef)
    },
    []
  )

  const resetPointerAnchor = useCallback((): void => {
    pointerSelectingRef.current = false
    pointerAnchorRef.current = null
    clearTimer(pointerSettleTimerRef)
  }, [])

  const readLiveTarget = useCallback(
    (editor: Editor | null, root: HTMLElement | null): RichMarkdownAnnotationTarget | null =>
      editor && root
        ? getRichMarkdownAnnotationTarget(
            editor,
            root,
            scrollContainerRef.current,
            pointerAnchorRef.current
          )
        : null,
    [scrollContainerRef]
  )

  return {
    annotationTarget,
    beginPointerSelection,
    clearAnnotationTarget,
    finishPointerSelection,
    readLiveTarget,
    resetPointerAnchor,
    setAnnotationTarget,
    syncAnnotationTarget
  }
}

export function useRichMarkdownReviewController({
  addDiffComment,
  allDiffComments,
  content,
  editorRef,
  filePath,
  markdownAnnotationFilePath,
  markdownAnnotationsEnabled,
  markdownReviewContent,
  markdownSourceLineOffset,
  rootRef,
  scrollContainerRef,
  noteSource,
  viewKey,
  worktreeId,
  worktreeRoot
}: UseRichMarkdownReviewControllerOptions) {
  const [annotationPopover, setAnnotationPopover, annotationOwnerRef] =
    useOwnedDiffCommentTarget<RichMarkdownAnnotationTarget>(worktreeId, noteSource)
  const annotationPopoverRef = useRef<RichMarkdownAnnotationTarget | null>(null)
  const canAnnotateRichMarkdownRef = useRef(false)
  const markdownCommentsRef = useRef<DiffComment[]>([])
  const markdownSourceLineOffsetRef = useRef(markdownSourceLineOffset)
  const {
    annotationTarget,
    beginPointerSelection,
    clearAnnotationTarget,
    finishPointerSelection,
    readLiveTarget,
    resetPointerAnchor,
    setAnnotationTarget,
    syncAnnotationTarget
  } = useRichMarkdownAnnotationTargetSync({
    annotationPopoverRef,
    canAnnotateRichMarkdownRef,
    markdownCommentsRef,
    markdownSourceLineOffsetRef,
    rootRef,
    scrollContainerRef
  })
  const {
    canAnnotateRichMarkdown,
    markdownComments,
    markdownReviewNotes,
    sourceRelativePath,
    unsentMarkdownReviewScope
  } = useRichMarkdownReviewData({
    allDiffComments,
    filePath,
    markdownAnnotationFilePath,
    markdownAnnotationsEnabled,
    markdownReviewContent,
    worktreeId,
    worktreeRoot
  })

  annotationPopoverRef.current = annotationPopover
  canAnnotateRichMarkdownRef.current = canAnnotateRichMarkdown
  markdownCommentsRef.current = markdownComments
  markdownSourceLineOffsetRef.current = markdownSourceLineOffset

  const copyFeedback = useRichMarkdownReviewCopyFeedback({
    markdownReviewContent,
    markdownReviewNotes,
    rootRef
  })
  const { clearReviewCopyTimers } = copyFeedback
  const rail = useRichMarkdownReviewRailController({
    canAnnotateRichMarkdown,
    content,
    editorRef,
    markdownComments,
    markdownSourceLineOffset,
    markdownSourceLineOffsetRef,
    scrollContainerRef
  })
  const { cancelNotePositionFrame, clearAttentionTimers, setReviewRailOpen } = rail
  const reviewRailExpanded = shouldExpandRichMarkdownReviewRail({
    hasReviewNotes: markdownComments.length > 0,
    reviewRailOpen: rail.reviewRailOpen,
    hasDraftNote: annotationPopover !== null
  })

  const clearAllAnnotationHighlights = useCallback((): void => {
    const editor = editorRef.current
    if (!editor) {
      return
    }
    editor.view.dispatch(
      editor.state.tr.setMeta(richMarkdownAnnotationHighlightPluginKey, {
        activeRange: null,
        noteRanges: []
      })
    )
  }, [editorRef])

  const clearAnnotationHighlight = useCallback((): void => {
    const editor = editorRef.current
    editor?.view.dispatch(editor.state.tr.setMeta(richMarkdownAnnotationHighlightPluginKey, null))
  }, [editorRef])

  const showAnnotationPopover = useCallback(
    (editor: Editor | null, target: RichMarkdownAnnotationTarget): void => {
      highlightActiveAnnotation(editor, target)
      // Claim the draft before setState so same-tick chords/repeats cannot remount it and discard typing.
      annotationPopoverRef.current = target
      // Why: opening a draft should reserve the notes rail immediately; saved notes stay visible.
      setReviewRailOpen(true)
      setAnnotationPopover(target)
      setAnnotationTarget(null)
    },
    [setAnnotationPopover, setAnnotationTarget, setReviewRailOpen]
  )
  const { onBodyChange, reopen, setSaving } = useUnmountedRichMarkdownNote({
    viewKey,
    rootRef,
    popoverRef: annotationPopoverRef,
    ownerRef: annotationOwnerRef,
    show: showAnnotationPopover
  })

  const clearTransientReviewState = useCallback((): void => {
    clearAttentionTimers()
    clearReviewCopyTimers()
    clearAllAnnotationHighlights()
    clearAnnotationTarget()
    cancelNotePositionFrame()
  }, [
    cancelNotePositionFrame,
    clearAllAnnotationHighlights,
    clearAnnotationTarget,
    clearAttentionTimers,
    clearReviewCopyTimers
  ])

  const submitAnnotation = useCallback(
    async (body: string): Promise<void> => {
      if (!annotationPopover || sourceRelativePath === null) {
        return
      }
      const submittedEditor = editorRef.current
      const owner = annotationOwnerRef.current
      if (!owner) {
        return
      }
      setSaving(true)
      const result = await addDiffComment(owner, {
        worktreeId,
        filePath: sourceRelativePath,
        source: 'markdown',
        startLine:
          annotationPopover.startLine === undefined
            ? undefined
            : annotationPopover.startLine + markdownSourceLineOffset,
        lineNumber: annotationPopover.lineNumber + markdownSourceLineOffset,
        selectedText: annotationPopover.selectedText,
        body,
        side: 'modified'
      }).finally(() => setSaving(false))
      if (!result) {
        // The draft stays open for retry.
        toast.error(
          translate('auto.components.editor.diffCommentSaveFailed', 'Failed to save comment')
        )
        return
      }
      if (
        !submittedEditor ||
        submittedEditor.isDestroyed ||
        annotationPopoverRef.current !== annotationPopover
      ) {
        return
      }
      const currentComments = markdownCommentsRef.current
      updateRichMarkdownAnnotationHighlightsAfterSubmit({
        annotationPopover,
        comments: currentComments.some((comment) => comment.id === result.id)
          ? currentComments
          : [...currentComments, result],
        editor: submittedEditor,
        markdownSourceLineOffset
      })
      setAnnotationPopover(null)
      clearAnnotationHighlight()
      window.getSelection()?.removeAllRanges()
    },
    [
      addDiffComment,
      annotationOwnerRef,
      annotationPopover,
      clearAnnotationHighlight,
      editorRef,
      markdownSourceLineOffset,
      sourceRelativePath,
      setAnnotationPopover,
      setSaving,
      worktreeId
    ]
  )

  // Report opened/retained composers so keyboard callers consume only handled chords.
  const openAnnotationPopover = useCallback(
    (requireLiveSelection = false): boolean => {
      if (!canAnnotateRichMarkdown) {
        return false
      }
      // Consume repeated open requests without remounting a composer and losing its draft.
      if (annotationPopoverRef.current) {
        return true
      }
      const editor = editorRef.current
      const root = rootRef.current
      // Flush native mouse selection before choosing the target; a chord can precede ProseMirror’s selection sync.
      if (editor) {
        flushPendingProseMirrorSelection(editor)
      }
      // Keyboard actions need live targets; mouse buttons may use the target their render exposed.
      const liveTarget = readLiveTarget(editor, root)
      const baseTarget = liveTarget ?? (requireLiveSelection ? null : annotationTarget)
      if (!baseTarget) {
        return false
      }
      const target = editor ? clampRichMarkdownAnnotationTarget(editor, baseTarget) : baseTarget
      if (
        !target ||
        hasRichMarkdownCommentForRange(markdownComments, target, markdownSourceLineOffset)
      ) {
        setAnnotationTarget(null)
        return false
      }
      onBodyChange('')
      showAnnotationPopover(editor, target)
      return true
    },
    [
      annotationTarget,
      canAnnotateRichMarkdown,
      editorRef,
      markdownComments,
      markdownSourceLineOffset,
      onBodyChange,
      readLiveTarget,
      rootRef,
      setAnnotationTarget,
      showAnnotationPopover
    ]
  )

  useEffect(() => {
    if (canAnnotateRichMarkdown) {
      return
    }
    // Remove transient highlights/popovers immediately when annotations become unavailable.
    clearAnnotationTarget()
    // oxlint-disable-next-line react-doctor/no-adjust-state-on-prop-change
    setAnnotationPopover(null)
    clearAllAnnotationHighlights()
  }, [
    canAnnotateRichMarkdown,
    clearAllAnnotationHighlights,
    clearAnnotationTarget,
    setAnnotationPopover
  ])

  return {
    ...copyFeedback,
    ...rail,
    annotationPopover,
    annotationTarget,
    beginPointerSelection,
    canAnnotateRichMarkdown,
    clearAnnotationHighlight,
    clearAnnotationTarget,
    clearAllAnnotationHighlights,
    clearTransientReviewState,
    finishPointerSelection,
    markdownComments,
    markdownCommentsRef,
    markdownSourceLineOffsetRef,
    onAnnotationBodyChange: onBodyChange,
    openAnnotationPopover,
    reopenKeptAnnotation: reopen,
    resetPointerAnchor,
    reviewRailExpanded,
    setAnnotationPopover,
    submitAnnotation,
    syncAnnotationTarget,
    unsentMarkdownReviewScope
  }
}

function highlightActiveAnnotation(
  editor: Editor | null,
  target: RichMarkdownAnnotationTarget
): void {
  editor?.view.dispatch(
    editor.state.tr.setMeta(richMarkdownAnnotationHighlightPluginKey, {
      activeRange: { from: target.from, to: target.to }
    })
  )
}

function cancelFrame(ref: MutableRefObject<number | null>): void {
  if (ref.current !== null) {
    window.cancelAnimationFrame(ref.current)
    ref.current = null
  }
}

function clearTimer(ref: MutableRefObject<number | null>): void {
  if (ref.current !== null) {
    window.clearTimeout(ref.current)
    ref.current = null
  }
}
