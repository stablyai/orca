import { useCallback } from 'react'
import { copyMarkdownReviewNotesForAgent } from '@/lib/editor/markdown/review-notes/markdown-review-note-copy'
import type { MarkdownReviewNote } from '@/lib/editor/markdown/review-notes/markdown-review-notes'
import type { DiffComment } from '#shared/file-review/diff-comment-types'
import type { MarkdownPreviewBlockRange } from '../render-tree/markdown-preview-types'
import { hasNestedAnnotationAtLine } from './markdown-preview-block-model'
import { useMarkdownPreviewMovedNotes } from './use-markdown-preview-moved-notes'
import { requestMarkdownPreviewEditorRevealFrame } from '../links/markdown-preview-editor-reveal'
import type { MarkdownPreviewFoundation } from '../surface/use-markdown-preview-foundation'
import type { MarkdownPreviewViewport } from '../viewport/use-markdown-preview-viewport'
import { motionSafeScrollBehavior } from '@/hooks/theme/usePrefersReducedMotion'

function isMarkdownAnnotationNavigationClick(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false
  }
  return !target.closest(
    'a,button,input,textarea,select,summary,[contenteditable="true"],.markdown-annotation-controls'
  )
}

export function useMarkdownPreviewReviewActions({
  foundation,
  viewport,
  displayedContent,
  markdownAnnotationsEnabled
}: {
  foundation: MarkdownPreviewFoundation
  viewport: MarkdownPreviewViewport
  displayedContent: string
  markdownAnnotationsEnabled: boolean
}) {
  const {
    rootRef,
    renderedContent,
    markdownReviewNotes,
    reviewNotesCopyMountedRef,
    setReviewNotesCopied,
    reviewNotesCopiedResetTimerRef,
    setCopiedReviewNoteId,
    copiedReviewNoteResetTimerRef,
    attentionReviewCommentTimeoutRef,
    pendingReviewActionFrameIdsRef,
    pendingReviewActionTimeoutIdsRef,
    reviewActionFrameGenerationRef,
    setAttentionReviewCommentId,
    setActiveReviewCommentId,
    markdownComments,
    activeReviewCommentId
  } = foundation
  const movedLines = useMarkdownPreviewMovedNotes(
    markdownComments,
    displayedContent,
    rootRef,
    markdownAnnotationsEnabled
  )
  const { clearReviewNotesCopiedResetTimer, clearCopiedReviewNoteResetTimer, scrollToSourceLine } =
    viewport

  const handleCopyMarkdownReviewNotes = useCallback(async (): Promise<void> => {
    if (markdownReviewNotes.length === 0) {
      return
    }
    try {
      const copied = await copyMarkdownReviewNotesForAgent({
        notes: markdownReviewNotes,
        content: renderedContent,
        writeClipboardText: window.api.ui.writeClipboardText
      })
      if (!copied || !reviewNotesCopyMountedRef.current) {
        return
      }
      clearReviewNotesCopiedResetTimer()
      setReviewNotesCopied(true)
      reviewNotesCopiedResetTimerRef.current = window.setTimeout(() => {
        reviewNotesCopiedResetTimerRef.current = null
        setReviewNotesCopied(false)
      }, 1600)
    } catch {
      // Best-effort clipboard action; failures usually mean the window is not focused.
    }
  }, [
    clearReviewNotesCopiedResetTimer,
    markdownReviewNotes,
    renderedContent,
    reviewNotesCopyMountedRef,
    reviewNotesCopiedResetTimerRef,
    setReviewNotesCopied
  ])

  const handleCopyMarkdownReviewNote = useCallback(
    async (note: MarkdownReviewNote): Promise<void> => {
      try {
        const copied = await copyMarkdownReviewNotesForAgent({
          notes: [note],
          content: renderedContent,
          writeClipboardText: window.api.ui.writeClipboardText
        })
        if (!copied || !reviewNotesCopyMountedRef.current) {
          return
        }
        clearCopiedReviewNoteResetTimer()
        setCopiedReviewNoteId(note.id)
        copiedReviewNoteResetTimerRef.current = window.setTimeout(() => {
          copiedReviewNoteResetTimerRef.current = null
          setCopiedReviewNoteId(null)
        }, 1600)
      } catch {
        // Best-effort clipboard action; failures usually mean the window is not focused.
      }
    },
    [
      clearCopiedReviewNoteResetTimer,
      copiedReviewNoteResetTimerRef,
      renderedContent,
      reviewNotesCopyMountedRef,
      setCopiedReviewNoteId
    ]
  )

  const pulseRenderedMarkdownReviewNote = useCallback(
    (commentId: string, isCurrent: () => boolean): void => {
      if (attentionReviewCommentTimeoutRef.current !== null) {
        const timeout = attentionReviewCommentTimeoutRef.current
        window.clearTimeout(timeout)
        pendingReviewActionTimeoutIdsRef.current = pendingReviewActionTimeoutIdsRef.current.filter(
          (pending) => pending !== timeout
        )
      }
      setAttentionReviewCommentId(null)
      if (!isCurrent()) {
        return
      }
      requestMarkdownPreviewEditorRevealFrame(pendingReviewActionFrameIdsRef, () => {
        if (!isCurrent()) {
          return
        }
        setAttentionReviewCommentId(commentId)
        if (!isCurrent()) {
          return
        }
        let completed = false
        let timeout: number | undefined
        timeout = window.setTimeout(() => {
          completed = true
          if (!isCurrent()) {
            return
          }
          pendingReviewActionTimeoutIdsRef.current =
            pendingReviewActionTimeoutIdsRef.current.filter((pending) => pending !== timeout)
          setAttentionReviewCommentId(null)
          if (isCurrent()) {
            attentionReviewCommentTimeoutRef.current = null
          }
        }, 900)
        if (!completed) {
          attentionReviewCommentTimeoutRef.current = timeout
          pendingReviewActionTimeoutIdsRef.current.push(timeout)
        }
      })
    },
    [
      attentionReviewCommentTimeoutRef,
      pendingReviewActionFrameIdsRef,
      pendingReviewActionTimeoutIdsRef,
      setAttentionReviewCommentId
    ]
  )

  const findRenderedMarkdownReviewNoteCard = useCallback(
    (commentId: string): HTMLElement | null => {
      const root = rootRef.current
      if (!root) {
        return null
      }
      return (
        Array.from(root.querySelectorAll<HTMLElement>('[data-markdown-review-note-id]')).find(
          (candidate) => candidate.dataset.markdownReviewNoteId === commentId
        ) ?? null
      )
    },
    [rootRef]
  )

  const scrollRenderedMarkdownReviewNoteIntoView = useCallback(
    (comment: DiffComment): void => {
      const generation = reviewActionFrameGenerationRef.current
      const isCurrent = (): boolean =>
        reviewNotesCopyMountedRef.current && reviewActionFrameGenerationRef.current === generation
      if (!isCurrent()) {
        return
      }
      setActiveReviewCommentId(comment.id)
      if (!isCurrent()) {
        return
      }
      pulseRenderedMarkdownReviewNote(comment.id, isCurrent)
      if (!isCurrent()) {
        return
      }
      requestMarkdownPreviewEditorRevealFrame(pendingReviewActionFrameIdsRef, () => {
        if (!isCurrent()) {
          return
        }
        findRenderedMarkdownReviewNoteCard(comment.id)?.scrollIntoView({
          behavior: motionSafeScrollBehavior(),
          block: 'center',
          inline: 'nearest'
        })
      })
    },
    [
      findRenderedMarkdownReviewNoteCard,
      pendingReviewActionFrameIdsRef,
      pulseRenderedMarkdownReviewNote,
      reviewActionFrameGenerationRef,
      reviewNotesCopyMountedRef,
      setActiveReviewCommentId
    ]
  )

  const scrollToReviewNote = useCallback(
    (comment: DiffComment): void => {
      setActiveReviewCommentId(comment.id)
      const lineNumber = movedLines.get(comment.id) ?? comment.lineNumber
      if (scrollToSourceLine(lineNumber)) {
        return
      }
      const root = rootRef.current
      if (!root) {
        return
      }
      const blocks = root.querySelectorAll<HTMLElement>('[data-source-line][data-source-end-line]')
      let target: HTMLElement | null = null
      for (const block of blocks) {
        const startLine = Number(block.dataset.sourceLine)
        const endLine = Number(block.dataset.sourceEndLine)
        if (startLine <= lineNumber && lineNumber <= endLine) {
          target = block
          break
        }
      }
      target?.scrollIntoView({ behavior: motionSafeScrollBehavior(), block: 'center' })
    },
    [movedLines, rootRef, scrollToSourceLine, setActiveReviewCommentId]
  )

  const getMarkdownCommentsForRange = useCallback(
    (range: MarkdownPreviewBlockRange): DiffComment[] =>
      markdownComments.filter(({ id, lineNumber }) => {
        const line = movedLines.get(id) ?? lineNumber
        return (
          range.startLine <= line &&
          line <= range.endLine &&
          !(range.nestedNodes && hasNestedAnnotationAtLine(range.nestedNodes, line))
        )
      }),
    [markdownComments, movedLines]
  )

  const handleAnnotatedMarkdownBlockClick = useCallback(
    (range: MarkdownPreviewBlockRange, event: React.MouseEvent<HTMLElement>): void => {
      if (!isMarkdownAnnotationNavigationClick(event.target)) {
        return
      }
      const commentsForBlock = getMarkdownCommentsForRange(range)
      const comment =
        commentsForBlock.find((candidate) => candidate.id !== activeReviewCommentId) ??
        commentsForBlock[0]
      if (!comment) {
        return
      }
      // An enclosing quote would otherwise select its own note instead.
      event.stopPropagation()
      scrollRenderedMarkdownReviewNoteIntoView(comment)
    },
    [activeReviewCommentId, getMarkdownCommentsForRange, scrollRenderedMarkdownReviewNoteIntoView]
  )

  return {
    handleCopyMarkdownReviewNotes,
    handleCopyMarkdownReviewNote,
    scrollToReviewNote,
    getMarkdownCommentsForRange,
    handleAnnotatedMarkdownBlockClick
  }
}

export type MarkdownPreviewReviewActions = ReturnType<typeof useMarkdownPreviewReviewActions>
