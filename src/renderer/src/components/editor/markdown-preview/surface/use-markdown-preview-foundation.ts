import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import {
  formatMarkdownReviewNotes,
  sortMarkdownReviewNotes,
  type MarkdownReviewNote
} from '@/lib/editor/markdown/review-notes/markdown-review-notes'
import type { MarkdownDocument } from '../../../../../../shared/file-listing/file-document'
import { getMarkdownDocumentIndex } from '../../markdown/documents/markdown-doc-links'
import { exceedsMarkdownRichModeSizeLimit } from '../../markdown/render-mode/markdown-rich-size-limit'
import { previewHasAnnotationBlockKey } from '../review/markdown-preview-annotation-shortcut'
import { selectMarkdownTableOfContents } from '../../markdown/navigation/markdown-toc-visibility-gate'
import { buildMarkdownPreviewTableOfContents } from '../../markdown/navigation/markdown-preview-table-of-contents'
import type { NotesSendMenuScope } from '../../review-note-delivery/NotesSendMenu'
import { useMarkdownPreviewSourceFoundation } from './use-markdown-preview-source-foundation'

export function useMarkdownPreviewFoundation({
  content,
  filePath,
  sourceFileId,
  sourceWorktreeId,
  sourceRuntimeEnvironmentId,
  showTableOfContents,
  markdownDocuments,
  markdownAnnotationsEnabled,
  disableImages = false,
  largePreview = false
}: {
  content: string
  filePath: string
  sourceFileId: string | null
  sourceWorktreeId: string | null
  sourceRuntimeEnvironmentId: string | null | undefined
  showTableOfContents: boolean
  markdownDocuments: MarkdownDocument[]
  disableImages?: boolean
  largePreview?: boolean
  markdownAnnotationsEnabled: boolean
}) {
  const t = useTranslate()
  const languageRevision = useUiLanguageRevision()
  const source = useMarkdownPreviewSourceFoundation({
    content,
    filePath,
    sourceFileId,
    sourceWorktreeId,
    sourceRuntimeEnvironmentId,
    prewarmImages: !disableImages && !largePreview
  })
  const {
    rootRef,
    renderedContent,
    frontmatterVisibleByFile,
    sourceWorktree,
    sourceRelativePath,
    markdownComments
  } = source

  const tableOfContentsItems = useMemo(
    () =>
      selectMarkdownTableOfContents(
        showTableOfContents && !exceedsMarkdownRichModeSizeLimit(renderedContent),
        renderedContent,
        buildMarkdownPreviewTableOfContents
      ),
    [renderedContent, showTableOfContents]
  )
  const markdownDocumentIndex = useMemo(
    () => getMarkdownDocumentIndex(markdownDocuments),
    [markdownDocuments]
  )
  const toggleableSourceFileId: string | null = sourceFileId ?? null
  const frontmatterVisible = toggleableSourceFileId
    ? (frontmatterVisibleByFile[toggleableSourceFileId] ?? true)
    : true
  const [activeAnnotationBlockKey, setActiveAnnotationBlockKey] = useState<string | null>(null)
  const activeAnnotationBlockKeyRef = useRef(activeAnnotationBlockKey)
  // Text selected in the block when its composer opened; the note and composer quote it instead of the whole block.
  const [annotationSelection, setAnnotationSelection] = useState<{
    blockKey: string
    selectedText: string
  } | null>(null)
  useEffect(() => {
    activeAnnotationBlockKeyRef.current = activeAnnotationBlockKey
  }, [activeAnnotationBlockKey])
  useEffect(() => {
    if (!activeAnnotationBlockKey) {
      return
    }
    const root = rootRef.current
    if (!root || previewHasAnnotationBlockKey(root, activeAnnotationBlockKey)) {
      return
    }
    setActiveAnnotationBlockKey(null)
  }, [activeAnnotationBlockKey, renderedContent, rootRef])
  const [reviewNotesCopied, setReviewNotesCopied] = useState(false)
  const [copiedReviewNoteId, setCopiedReviewNoteId] = useState<string | null>(null)
  const reviewNotesCopiedResetTimerRef = useRef<number | null>(null)
  const copiedReviewNoteResetTimerRef = useRef<number | null>(null)
  const reviewNotesCopyMountedRef = useRef(false)
  const [activeReviewCommentId, setActiveReviewCommentId] = useState<string | null>(null)
  const [attentionReviewCommentId, setAttentionReviewCommentId] = useState<string | null>(null)
  const attentionReviewCommentTimeoutRef = useRef<number | null>(null)
  const pendingReviewActionFrameIdsRef = useRef<number[]>([])
  const pendingReviewActionTimeoutIdsRef = useRef<number[]>([])
  const reviewActionFrameGenerationRef = useRef(0)
  const markdownReviewNotes = useMemo(
    () => sortMarkdownReviewNotes(markdownComments as MarkdownReviewNote[]),
    [markdownComments]
  )
  const unsentMarkdownReviewNotes = useMemo(
    () => markdownReviewNotes.filter((note) => !note.sentAt),
    [markdownReviewNotes]
  )
  const unsentMarkdownReviewScope = useMemo<NotesSendMenuScope<MarkdownReviewNote>[]>(
    () => [
      {
        id: 'all',
        label: t('auto.components.editor.MarkdownPreview.ddf087d12e', 'All unsent notes'),
        notes: unsentMarkdownReviewNotes,
        formatPrompt: (notes) => formatMarkdownReviewNotes(notes, renderedContent)
      }
    ],
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- translate() reads the UI language implicitly.
    [renderedContent, unsentMarkdownReviewNotes, languageRevision, t]
  )
  const canShowReviewTools = Boolean(
    markdownAnnotationsEnabled && sourceWorktree && sourceRelativePath !== null
  )

  return {
    ...source,
    tableOfContentsItems,
    markdownDocumentIndex,
    frontmatterVisible,
    activeAnnotationBlockKey,
    setActiveAnnotationBlockKey,
    activeAnnotationBlockKeyRef,
    annotationSelection,
    setAnnotationSelection,
    reviewNotesCopied,
    setReviewNotesCopied,
    copiedReviewNoteId,
    setCopiedReviewNoteId,
    reviewNotesCopiedResetTimerRef,
    copiedReviewNoteResetTimerRef,
    reviewNotesCopyMountedRef,
    activeReviewCommentId,
    setActiveReviewCommentId,
    attentionReviewCommentId,
    setAttentionReviewCommentId,
    attentionReviewCommentTimeoutRef,
    pendingReviewActionFrameIdsRef,
    pendingReviewActionTimeoutIdsRef,
    reviewActionFrameGenerationRef,
    markdownReviewNotes,
    unsentMarkdownReviewScope,
    canShowReviewTools
  }
}

export type MarkdownPreviewFoundation = ReturnType<typeof useMarkdownPreviewFoundation>
