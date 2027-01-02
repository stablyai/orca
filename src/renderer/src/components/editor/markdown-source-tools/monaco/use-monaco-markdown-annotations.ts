import { useMarkdownNoteFocus } from '@/components/diff-comments/markdown-note-focus'
import { BoundedMap } from '#shared/collections/bounded-map'
import {
  diffCommentOwnerKey,
  type DiffCommentOwner
} from '@/store/slices/diff-comments/diff-comment-owner'
import { pathSpellingMatcher } from '#shared/git/status/git-path-decoration'
import { lazyWorktreeHostFoldsUnicodeSpellings } from '@/runtime/hosts/platform/worktree-host-folds-unicode-spellings'
import {
  useDiffCommentView,
  useOwnedDiffCommentTarget
} from '../../../diff-comments/use-diff-comment-owner'
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction
} from 'react'
import type { editor } from 'monaco-editor'
import type { DiffComment } from '#shared/file-review/diff-comment-types'
import type { WorkspaceResource } from '@/lib/workspace/ownership/workspace-copy-owner'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { isMarkdownComment } from '@/lib/source-control/review/comments/diff-comment-compat'
import {
  formatMarkdownReviewNotes,
  getMarkdownReviewHighlightedText,
  type MarkdownReviewNote
} from '@/lib/editor/markdown/review-notes/markdown-review-notes'
import type { DiffCommentLineTarget } from '../../../diff-comments/diff-comment-line-range'
import {
  mapDiffCommentDraftThroughEdit,
  remapDiffCommentDraft
} from '../../../diff-comments/diff-comment-draft-remap'
import { useDiffCommentDecorator } from '../../../diff-comments/useDiffCommentDecorator'
import {
  getDiffCommentPopoverLeft,
  getDiffCommentPopoverTop
} from '../../../diff-comments/diff-comment-popover-position'
import {
  getMonacoMarkdownSelectionAnnotationTarget,
  type MonacoMarkdownSelectionAnnotationTarget
} from './monaco-markdown-selection-annotation'
import { findNearestQuotedLines } from './nearest-quoted-lines'
import { appStoreActions } from '@/store/actions'
import { useNoteBoxInUseRef } from '@/components/diff-comments/use-note-box-in-use'

export type MarkdownCommentPopoverState = Omit<
  MonacoMarkdownSelectionAnnotationTarget,
  'selectedText'
> & {
  selectedText?: string
  /** Changes when another box replaces an open one; the lines can't tell, as edits move them. */
  box?: number
  body?: string
  /** That text was being typed when the view left, so the box takes the keyboard back. */
  inUse?: boolean
  onBodyChange?: (body: string) => void
}

// Session memory, like the rich editor's unmounted notes: one per view, reopened once.
type KeptNote = MarkdownCommentPopoverState & { owner: DiffCommentOwner }
const keptNotes = new BoundedMap<string, KeptNote>({ maxEntries: 50 })
const noteKey = (viewStateKey: string, owner: DiffCommentOwner): string =>
  `${viewStateKey}\0${diffCommentOwnerKey(owner)}`

function useMarkdownCommentTarget(
  params: Parameters<typeof useMonacoMarkdownAnnotations>[0],
  owner: DiffCommentOwner | null
) {
  const { viewStateKey, mountedEditor, editorContainerRef, worktreeId, noteSource } = params
  const target = useOwnedDiffCommentTarget<MarkdownCommentPopoverState>(worktreeId, noteSource)
  const [popover, show, ownerRef] = target
  const bodyRef = useRef('')
  const savingRef = useRef(0)
  const inUseRef = useNoteBoxInUseRef(editorContainerRef)
  const initialBody = useEffectEvent(() => popover?.body ?? '')
  const box = popover && (popover.box ?? 0)
  useEffect(() => {
    bodyRef.current = initialBody()
  }, [box])
  const keepNote = useEffectEvent(() => {
    const captured = ownerRef.current
    if (popover && captured && !savingRef.current && bodyRef.current.trim()) {
      const draft = {
        ...popover,
        owner: captured,
        body: bodyRef.current,
        inUse: inUseRef.current
      }
      keptNotes.set(noteKey(viewStateKey, captured), draft)
    }
  })
  useEffect(() => () => keepNote(), [])
  useEffect(() => {
    const model = mountedEditor?.getModel()
    const key = owner && noteKey(viewStateKey, owner)
    const kept = key && keptNotes.get(key)
    if (!mountedEditor || !model || !key || !kept) {
      return
    }
    keptNotes.delete(key)
    if (!popover) {
      const quote = kept.selectedText?.replaceAll('\r\n', '\n') ?? ''
      const start = kept.startLine ?? kept.lineNumber
      const lines = model.getLinesContent()
      const inPlace = lines.slice(start - 1, kept.lineNumber).join('\n')
      const nearest = inPlace.includes(quote)
        ? undefined
        : findNearestQuotedLines(lines, quote, start)
      const lineNumber = Math.min(nearest?.endLine ?? kept.lineNumber, lines.length)
      const first = Math.min(nearest?.startLine ?? start, lineNumber)
      const top = getDiffCommentPopoverTop(mountedEditor, lineNumber, undefined) ?? 0
      const left = getDiffCommentPopoverLeft(mountedEditor, editorContainerRef.current) ?? undefined
      show({ ...kept, lineNumber, startLine: first === lineNumber ? undefined : first, top, left })
      ownerRef.current = kept.owner
    }
  }, [editorContainerRef, mountedEditor, owner, ownerRef, popover, show, viewStateKey])
  return { target, bodyRef, savingRef }
}

type MonacoMarkdownAnnotations = {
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
  viewStateKey: string
  mountedEditor: editor.IStandaloneCodeEditor | null
  editorContainerRef: MutableRefObject<HTMLDivElement | null>
  relativePath: string
  content: string
  language: string
  worktreeId: string | undefined
  noteSource: WorkspaceResource
  markdownAnnotationsEnabled: boolean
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
    markdownAnnotationsEnabled
  } = params

  const { owner: commentOwner, comments: allDiffComments } = useDiffCommentView(
    worktreeId,
    noteSource
  )
  const addDiffComment = appStoreActions.addDiffComment
  const deleteDiffComment = appStoreActions.deleteDiffComment
  const updateDiffComment = appStoreActions.updateDiffComment
  const scrollToDiffCommentId = useAppStoreKey('scrollToDiffCommentId')
  const setScrollToDiffCommentId = appStoreActions.setScrollToDiffCommentId

  const markdownComments = useMemo(() => {
    const matchesPath = pathSpellingMatcher(
      relativePath,
      lazyWorktreeHostFoldsUnicodeSpellings(worktreeId ?? null)
    )
    return (allDiffComments ?? []).filter((c) => isMarkdownComment(c) && matchesPath(c.filePath))
  }, [allDiffComments, relativePath, worktreeId])

  const { target, bodyRef, savingRef } = useMarkdownCommentTarget(params, commentOwner)
  const [commentPopover, setCommentPopover, commentPopoverOwnerRef] = target
  const [selectionAnnotationTarget, setSelectionAnnotationTarget] =
    useState<MonacoMarkdownSelectionAnnotationTarget | null>(null)
  // Why: claim drafts synchronously so a same-tick second chord can't remount the composer before React commits state.
  const commentPopoverRef = useRef<MarkdownCommentPopoverState | null>(null)
  useEffect(() => {
    commentPopoverRef.current = commentPopover
  }, [commentPopover])

  const shouldShowMarkdownAnnotations =
    markdownAnnotationsEnabled && language === 'markdown' && Boolean(worktreeId && commentOwner)
  // Why: the mount closure installs keydown listeners once, so the shortcut reads current enablement through a ref.
  const shouldShowMarkdownAnnotationsRef = useRef(shouldShowMarkdownAnnotations)
  useEffect(() => {
    shouldShowMarkdownAnnotationsRef.current = shouldShowMarkdownAnnotations
  }, [shouldShowMarkdownAnnotations])

  const edit = useMarkdownNoteFocus(
    editorContainerRef,
    params.viewStateKey,
    shouldShowMarkdownAnnotations ? commentOwner : null,
    markdownComments
  )
  const pendingScrollForThisEditor = useMemo(() => {
    if (!shouldShowMarkdownAnnotations || !scrollToDiffCommentId) {
      return null
    }
    return markdownComments.some((c) => c.id === scrollToDiffCommentId)
      ? scrollToDiffCommentId
      : null
  }, [markdownComments, scrollToDiffCommentId, shouldShowMarkdownAnnotations])
  const formatMarkdownCommentPrompt = useCallback(
    (comment: DiffComment) => formatMarkdownReviewNotes([comment as MarkdownReviewNote], content),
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
      const isSameLines =
        commentPopover?.lineNumber === lineNumber && commentPopover.startLine === startLine
      setCommentPopover({
        box: (commentPopover?.box ?? 0) + (isSameLines ? 0 : 1),
        lineNumber,
        startLine,
        top,
        left: mountedEditor
          ? (getDiffCommentPopoverLeft(mountedEditor, editorContainerRef.current) ?? undefined)
          : undefined,
        // Snapshot at open so edits above the composer or later can't re-point the note's excerpt.
        selectedText:
          getMarkdownReviewHighlightedText(content, { lineNumber, startLine }) || undefined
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
    pendingScrollCommentId: pendingScrollForThisEditor ?? edit.scrollTo,
    onPendingScrollConsumed: pendingScrollForThisEditor
      ? () => setScrollToDiffCommentId(null)
      : edit.scrolled
  })

  const openPopover = useEffectEvent(() => commentPopover)
  // Why the box alone: position updates don't resubscribe.
  const box = commentPopover && (commentPopover.box ?? 0)
  useEffect(() => {
    const model = mountedEditor?.getModel()
    const opened = openPopover()
    if (!mountedEditor || !model || !opened) {
      return
    }
    let noted: DiffCommentLineTarget = opened
    let base = { noted, lines: model.getLinesContent() }
    const update = (): void => {
      const { lineNumber, startLine } = noted
      const top = getDiffCommentPopoverTop(mountedEditor, lineNumber, undefined)
      const left = getDiffCommentPopoverLeft(mountedEditor, editorContainerRef.current)
      setCommentPopover((prev) =>
        prev
          ? { ...prev, lineNumber, startLine, top: top ?? prev.top, left: left ?? prev.left }
          : prev
      )
    }
    const textSub = mountedEditor.onDidChangeModelContent(() => {
      const lines = model.getLinesContent()
      noted = remapDiffCommentDraft(base.noted, base.lines, lines)
      const isDeleted =
        lines.length < base.lines.length &&
        mapDiffCommentDraftThroughEdit(base.noted, base.lines, lines) === null
      // Comparing with the text before a deletion lets Undo bring the note back to its lines.
      if (!isDeleted) {
        base = { noted, lines }
      }
      update()
    })
    const scrollSub = mountedEditor.onDidScrollChange(update)
    const contentSub = mountedEditor.onDidContentSizeChange(update)
    const layoutSub = mountedEditor.onDidLayoutChange(update)
    return () => {
      textSub.dispose()
      scrollSub.dispose()
      contentSub.dispose()
      layoutSub.dispose()
    }
  }, [mountedEditor, box, editorContainerRef, setCommentPopover])

  useEffect(() => {
    if (!mountedEditor || !shouldShowMarkdownAnnotations || commentPopover) {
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
  }, [commentPopover, editorContainerRef, mountedEditor, shouldShowMarkdownAnnotations])

  const handleSubmitMarkdownComment = async (body: string): Promise<void> => {
    if (!commentPopover || !worktreeId) {
      return
    }
    const owner = commentPopoverOwnerRef.current
    savingRef.current += owner ? 1 : 0
    const result = await (owner
      ? addDiffComment(owner, {
          worktreeId,
          filePath: relativePath,
          source: 'markdown',
          startLine: commentPopover.startLine,
          lineNumber: commentPopover.lineNumber,
          selectedText: commentPopover.selectedText,
          body,
          side: 'modified'
        }).finally(() => --savingRef.current)
      : null)
    if (result) {
      bodyRef.current = ''
      setCommentPopover(null)
    } else {
      // The draft stays open for retry.
      toast.error(t('auto.components.editor.diffCommentSaveFailed', 'Failed to save comment'))
    }
  }

  return {
    shouldShowMarkdownAnnotations,
    shouldShowMarkdownAnnotationsRef,
    commentPopover: commentPopover && {
      ...commentPopover,
      onBodyChange: (body) => {
        bodyRef.current = body
      }
    },
    setCommentPopover,
    commentPopoverRef,
    selectionAnnotationTarget,
    setSelectionAnnotationTarget,
    handleSubmitMarkdownComment
  }
}
