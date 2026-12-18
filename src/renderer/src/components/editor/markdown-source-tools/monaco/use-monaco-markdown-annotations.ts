import { pathSpellingMatcher } from '../../../../../../shared/git/status/git-path-decoration'
import { lazyWorktreeHostFoldsUnicodeSpellings } from '@/runtime/hosts/platform/worktree-host-folds-unicode-spellings'
import {
  useDiffCommentView,
  useOwnedDiffCommentTarget
} from '../../../diff-comments/use-diff-comment-owner'
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction
} from 'react'
import type { editor } from 'monaco-editor'
import type { DiffComment } from '../../../../../../shared/file-review/diff-comment-types'
import type { WorkspaceResource } from '@/lib/workspace/ownership/workspace-copy-owner'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  getDiffCommentSource,
  isMarkdownComment
} from '@/lib/source-control/review/comments/diff-comment-compat'
import {
  formatMarkdownReviewNotes,
  getMarkdownReviewHighlightedText
} from '@/lib/editor/markdown/review-notes/markdown-review-notes'
import { formatDiffComment } from '../../../../../../shared/file-review/diff-comments-format'
import { useDiffCommentDecorator } from '../../../diff-comments/useDiffCommentDecorator'
import {
  getDiffCommentPopoverLeft,
  getDiffCommentPopoverTop
} from '../../../diff-comments/diff-comment-popover-position'
import {
  getMonacoMarkdownSelectionAnnotationTarget,
  MONACO_REVIEW_NOTES_AVAILABLE,
  type MonacoMarkdownSelectionAnnotationTarget
} from './monaco-markdown-selection-annotation'
import { appStoreActions } from '@/store/actions'

export type MarkdownCommentPopoverState = Omit<
  MonacoMarkdownSelectionAnnotationTarget,
  'selectedText'
> & {
  selectedText?: string
}

export type MonacoMarkdownAnnotations = {
  shouldShowMarkdownAnnotations: boolean
  shouldShowMarkdownAnnotationsRef: MutableRefObject<boolean>
  commentPopover: MarkdownCommentPopoverState | null
  setCommentPopover: Dispatch<SetStateAction<MarkdownCommentPopoverState | null>>
  commentPopoverRef: MutableRefObject<MarkdownCommentPopoverState | null>
  selectionAnnotationTarget: MonacoMarkdownSelectionAnnotationTarget | null
  setSelectionAnnotationTarget: Dispatch<
    SetStateAction<MonacoMarkdownSelectionAnnotationTarget | null>
  >
  handleSubmitMarkdownComment: (body: string) => Promise<void>
}

export function useMonacoMarkdownAnnotations(params: {
  mountedEditor: editor.IStandaloneCodeEditor | null
  editorContainerRef: MutableRefObject<HTMLDivElement | null>
  relativePath: string
  content: string
  language: string
  worktreeId: string | undefined
  noteSource: WorkspaceResource
  markdownAnnotationsEnabled: boolean
  fileAnnotationsEnabled: boolean
}): MonacoMarkdownAnnotations {
  const t = useTranslate()
  const {
    mountedEditor,
    editorContainerRef,
    relativePath,
    content,
    language,
    worktreeId,
    noteSource,
    markdownAnnotationsEnabled,
    fileAnnotationsEnabled
  } = params

  const { owner: commentOwner, comments: allDiffComments } = useDiffCommentView(
    worktreeId,
    noteSource
  )
  const addDiffComment = appStoreActions.addDiffComment
  const deleteDiffComment = appStoreActions.deleteDiffComment
  const updateDiffComment = appStoreActions.updateDiffComment
  const scrollToDiffCommentId = useAppStoreKey('scrollToDiffCommentId')
  const showAddButton = useAppStoreKey(
    'settings',
    (settings) => settings?.editorReviewNoteButtonEnabled !== false
  )
  const setScrollToDiffCommentId = appStoreActions.setScrollToDiffCommentId

  const markdownComments = useMemo(() => {
    const matchesPath = pathSpellingMatcher(
      relativePath,
      lazyWorktreeHostFoldsUnicodeSpellings(worktreeId ?? null)
    )
    return (allDiffComments ?? []).filter(
      (c) =>
        getDiffCommentSource(c) === (language === 'markdown' ? 'markdown' : 'file') &&
        matchesPath(c.filePath)
    )
  }, [allDiffComments, language, relativePath, worktreeId])

  const [commentPopover, setCommentPopover, commentPopoverOwnerRef] =
    useOwnedDiffCommentTarget<MarkdownCommentPopoverState>(worktreeId, noteSource)
  const [selectionAnnotationTarget, setSelectionAnnotationTarget] =
    useState<MonacoMarkdownSelectionAnnotationTarget | null>(null)
  // Why: claim drafts synchronously so a same-tick second chord can't remount the composer before React commits state.
  const commentPopoverRef = useRef<MarkdownCommentPopoverState | null>(null)
  useEffect(() => {
    commentPopoverRef.current = commentPopover
  }, [commentPopover])

  const shouldShowMarkdownAnnotations =
    (language === 'markdown' ? markdownAnnotationsEnabled : fileAnnotationsEnabled) &&
    Boolean(worktreeId && commentOwner)
  // Why: the mount closure installs keydown listeners once, so the shortcut reads current enablement through a ref.
  const shouldShowMarkdownAnnotationsRef = useRef(shouldShowMarkdownAnnotations)
  useEffect(() => {
    shouldShowMarkdownAnnotationsRef.current = shouldShowMarkdownAnnotations
    const availability = mountedEditor?.createContextKey<boolean>(
      MONACO_REVIEW_NOTES_AVAILABLE,
      false
    )
    availability?.set(shouldShowMarkdownAnnotations)
    return () => availability?.reset()
  }, [mountedEditor, shouldShowMarkdownAnnotations])

  const pendingScrollForThisEditor = useMemo(() => {
    if (!shouldShowMarkdownAnnotations || !scrollToDiffCommentId) {
      return null
    }
    return markdownComments.some((c) => c.id === scrollToDiffCommentId)
      ? scrollToDiffCommentId
      : null
  }, [markdownComments, scrollToDiffCommentId, shouldShowMarkdownAnnotations])
  const formatMarkdownCommentPrompt = useCallback(
    (comment: DiffComment) =>
      isMarkdownComment(comment)
        ? formatMarkdownReviewNotes([comment], content)
        : formatDiffComment(comment),
    [content]
  )

  useDiffCommentDecorator({
    commentOwner,
    editor: shouldShowMarkdownAnnotations ? mountedEditor : null,
    filePath: relativePath,
    worktreeId: worktreeId ?? '',
    comments: shouldShowMarkdownAnnotations ? markdownComments : [],
    pendingCommentTarget: commentPopover,
    onAddCommentClick: ({ lineNumber, startLine, top }) => {
      setSelectionAnnotationTarget(null)
      setCommentPopover({
        lineNumber,
        startLine,
        top,
        left: mountedEditor
          ? (getDiffCommentPopoverLeft(mountedEditor, editorContainerRef.current) ?? undefined)
          : undefined,
        // Snapshot at open so edits above the composer or later can't re-point the note's excerpt.
        selectedText:
          getMarkdownReviewHighlightedText(mountedEditor?.getValue() ?? content, {
            lineNumber,
            startLine
          }) || undefined
      })
    },
    onDeleteComment: (id) => {
      if (worktreeId) {
        void (commentOwner && deleteDiffComment(commentOwner, id))
      }
    },
    onUpdateComment: worktreeId
      ? (id, body) =>
          commentOwner ? updateDiffComment(commentOwner, id, body) : Promise.resolve(false)
      : undefined,
    formatCommentPrompt: formatMarkdownCommentPrompt,
    pendingScrollCommentId: pendingScrollForThisEditor,
    onPendingScrollConsumed: () => setScrollToDiffCommentId(null)
  })

  // Why the line number alone: match DiffViewer, so popover top updates don't resubscribe.
  const popoverLineNumber = commentPopover?.lineNumber
  useEffect(() => {
    if (!mountedEditor || popoverLineNumber === undefined) {
      return
    }
    const update = (): void => {
      const top = getDiffCommentPopoverTop(mountedEditor, popoverLineNumber, undefined)
      const left = getDiffCommentPopoverLeft(mountedEditor, editorContainerRef.current)
      setCommentPopover((prev) =>
        prev ? { ...prev, top: top ?? prev.top, left: left == null ? prev.left : left } : prev
      )
    }
    const scrollSub = mountedEditor.onDidScrollChange(update)
    const contentSub = mountedEditor.onDidContentSizeChange(update)
    const layoutSub = mountedEditor.onDidLayoutChange(update)
    return () => {
      scrollSub.dispose()
      contentSub.dispose()
      layoutSub.dispose()
    }
  }, [mountedEditor, popoverLineNumber, editorContainerRef, setCommentPopover])

  useEffect(() => {
    if (!mountedEditor || !shouldShowMarkdownAnnotations || !showAddButton || commentPopover) {
      setSelectionAnnotationTarget(null)
      return
    }
    const update = (): void => {
      const left = getDiffCommentPopoverLeft(mountedEditor, editorContainerRef.current)
      setSelectionAnnotationTarget(
        getMonacoMarkdownSelectionAnnotationTarget(
          mountedEditor,
          mountedEditor.getSelection(),
          left ?? undefined
        )
      )
    }
    update()
    const selectionSub = mountedEditor.onDidChangeCursorSelection(update)
    const scrollSub = mountedEditor.onDidScrollChange(update)
    const layoutSub = mountedEditor.onDidLayoutChange(update)
    return () => {
      selectionSub.dispose()
      scrollSub.dispose()
      layoutSub.dispose()
    }
  }, [
    commentPopover,
    editorContainerRef,
    mountedEditor,
    shouldShowMarkdownAnnotations,
    showAddButton
  ])

  const handleSubmitMarkdownComment = async (body: string): Promise<void> => {
    if (!commentPopover || !worktreeId) {
      return
    }
    const owner = commentPopoverOwnerRef.current
    const result = await (owner
      ? addDiffComment(owner, {
          worktreeId,
          filePath: relativePath,
          source: language === 'markdown' ? 'markdown' : 'file',
          startLine: commentPopover.startLine,
          lineNumber: commentPopover.lineNumber,
          selectedText: commentPopover.selectedText,
          body,
          side: 'modified'
        })
      : null)
    if (result) {
      setCommentPopover(null)
    } else {
      // The draft stays open for retry.
      toast.error(t('auto.components.editor.diffCommentSaveFailed', 'Failed to save comment'))
    }
  }

  return {
    shouldShowMarkdownAnnotations,
    shouldShowMarkdownAnnotationsRef,
    commentPopover,
    setCommentPopover,
    commentPopoverRef,
    selectionAnnotationTarget: showAddButton ? selectionAnnotationTarget : null,
    setSelectionAnnotationTarget,
    handleSubmitMarkdownComment
  }
}
