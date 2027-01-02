import { useEditorAutoFocusOwnerRef } from '../../commands/editor-command-owner-context'
import { useDiffCommentView } from '../../../diff-comments/use-diff-comment-owner'
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useFileOwnerRuntimeTarget } from '@/runtime/rpc/targets/use-worktree-runtime-target'
import { useEditorState, type Editor } from '@tiptap/react'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useLocalImagePick } from '../images/useLocalImagePick'
import { useRichMarkdownSearch } from '../search/useRichMarkdownSearch'
import type { LinkBubbleState } from '../links/RichMarkdownLinkBubble'
import { useLinkBubble } from '../links/useLinkBubble'
import { useEditorScrollRestore } from '../viewport/useEditorScrollRestore'
import { useRichMarkdownSelectionSnapshot } from '../viewport/rich-markdown-selection-restore'
import { useRichMarkdownViewport } from '../viewport/useRichMarkdownViewport'
import { useModifierHeldClass } from '../viewport/useModifierHeldClass'
import { useRichMarkdownTableOfContents } from '../viewport/use-rich-markdown-table-of-contents'
import { RichMarkdownEditorSurface } from './RichMarkdownEditorSurface'
import {
  RichMarkdownPageStarters,
  useRichMarkdownPageStartersVisible
} from './RichMarkdownPageStarters'
import { useRichMarkdownEditorInstance } from './useRichMarkdownEditorInstance'
import { useRichMarkdownMenuController } from '../commands/useRichMarkdownMenuController'
import { useRichMarkdownProgrammaticSync } from './useRichMarkdownProgrammaticSync'
import { useRichMarkdownReconcileRoundTrip } from '../document/useRichMarkdownReconcileRoundTrip'
import { useRichMarkdownPendingSerialization } from '../document/useRichMarkdownPendingSerialization'
import { useRichMarkdownReviewController } from '../review/useRichMarkdownReviewController'
import { useRichMarkdownReviewEditorEffects } from '../review/useRichMarkdownReviewEditorEffects'
import {
  isRichMarkdownContextCommandTarget,
  isRichMarkdownTableContextCommand,
  runRichMarkdownContextCommand
} from '../commands/rich-markdown-context-command-routing'
import { useRichMarkdownSpellcheckAttribute } from './rich-markdown-spellcheck'
import { useRichMarkdownPendingFocus } from './useRichMarkdownPendingFocus'
import { useRichMarkdownPendingAnchor } from './useRichMarkdownPendingAnchor'
import { useRichMarkdownSuperscriptLinkSetup } from '../citations/useRichMarkdownSuperscriptLinkSetup'
import {
  formatSelectedHtmlSuperscriptLinkStatus,
  getSelectedHtmlSuperscriptLinkStatus
} from '../links/rich-markdown-selected-link-actions'
import type { RichMarkdownEditorProps } from './rich-markdown-editor-props'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import {
  cancelInterruptedNoteEditOnInput,
  hasInterruptedNoteEdit
} from '@/components/diff-comments/note-edit-focus'
import {
  diffCommentEditKey,
  diffCommentOwnerKey
} from '@/store/slices/diff-comments/diff-comment-owner'

export default function RichMarkdownEditor({
  fileId,
  viewStateId,
  content,
  filePath,
  relativePath,
  worktreeId,
  externalSshTargetId,
  runtimeEnvironmentId,
  operationProvenance,
  scrollCacheKey,
  isEmptyUntitledPageCandidate = false,
  onContentChange,
  onApplyRawMarkdownDocument,
  onDirtyStateHint,
  onSave,
  onOpenDocLink,
  markdownDocuments,
  showTableOfContents = false,
  onCloseTableOfContents,
  markdownAnnotationsEnabled = false,
  markdownAnnotationFilePath,
  markdownSourceLineOffset = 0,
  markdownReviewContent = content,
  headerSlot,
  pendingAnchor = null,
  onPendingAnchorSettled
}: RichMarkdownEditorProps): React.JSX.Element {
  const t = useTranslate()
  const rootRef = useRef<HTMLDivElement | null>(null)
  const richMarkdownSpellcheckEnabled = useAppStoreKey(
    'settings',
    (settings) => settings?.richMarkdownSpellcheckEnabled ?? true
  )
  const runtimeTarget = useFileOwnerRuntimeTarget(worktreeId, runtimeEnvironmentId)
  const editorFontZoomLevel = useAppStoreKey('editorFontZoomLevel')
  const activateMarkdownLink = appStoreActions.activateMarkdownLink
  // One read: the stable notes array and the copy it belongs to; filter below so unrelated writes don't invalidate.
  const noteSource = { runtimeEnvironmentId, externalSshTargetId, operationProvenance }
  const { owner: commentOwner, comments: allDiffComments } = useDiffCommentView(
    worktreeId,
    noteSource
  )
  const addDiffComment = appStoreActions.addDiffComment
  const deleteDiffComment = appStoreActions.deleteDiffComment
  const updateDiffComment = appStoreActions.updateDiffComment
  const clearDeliveredDiffComments = appStoreActions.clearDeliveredDiffComments
  const { codec, htmlSuperscriptLinkContext, worktreeRoot } = useRichMarkdownSuperscriptLinkSetup({
    filePath,
    runtimeEnvironmentId,
    worktreeId
  })
  const scrollContainerRef = useRef<HTMLDivElement | null>(null)
  const menu = useRichMarkdownMenuController({ markdownDocuments })
  const isMac = navigator.userAgent.includes('Mac')
  // Admit empty-page mode once on mount so the view keeps its page canvas across its own rename.
  const [pageTitleMode] = useState(() => isEmptyUntitledPageCandidate && content === '')
  const lastCommittedMarkdownRef = useRef(content)
  // Keep raw source and canonical baselines for three-way reconciliation that preserves untouched formatting.
  const originalSourceRef = useRef(content)
  const baseCanonicalRef = useRef('')
  const onContentChangeRef = useRef(onContentChange)
  const onDirtyStateHintRef = useRef(onDirtyStateHint)
  const onSaveRef = useRef(onSave)
  const onOpenDocLinkRef = useRef(onOpenDocLink)
  const handleLocalImagePickRef = useRef<() => void>(() => {})
  const openSearchRef = useRef<() => void>(() => {})
  // Read the live instance because ProseMirror retains the first handleKeyDown closure, whose editor was null.
  const editorRef = useRef<Editor | null>(null)
  const cancelAutoFocusRef = useRef<(() => void) | null>(null)
  const autoFocusOwnerRef = useEditorAutoFocusOwnerRef()
  // An explicit open can consume its request before Tiptap's delayed onCreate.
  const [focusRequest] = useState(() => useAppStore.getState().pendingEditorFocusRequest)
  // Load repairs emit onUpdate; suppress them so initialization cannot mark untouched files dirty.
  const isInitializingRef = useRef(true)
  // Ignore maintenance transactions from reloads, repairs and image refreshes so split panes cannot dirty shared content without user edits.
  const isApplyingProgrammaticUpdateRef = useRef(false)
  const [linkBubble, setLinkBubble] = useState<LinkBubbleState | null>(null)
  const [isEditingLink, setIsEditingLink] = useState(false)
  const [rootElement, setRootElementState] = useState<HTMLDivElement | null>(null)
  const isEditingLinkRef = useRef(false)
  const typedEmptyOrderedListMarkerRef = useRef(false)
  const review = useRichMarkdownReviewController({
    addDiffComment,
    allDiffComments,
    content,
    editorRef,
    filePath,
    markdownAnnotationFilePath,
    // Notes of an unknown copy can't be added to.
    markdownAnnotationsEnabled: markdownAnnotationsEnabled && commentOwner !== null,
    markdownReviewContent,
    markdownSourceLineOffset,
    rootRef,
    scrollContainerRef,
    noteSource,
    // A scroll key can be a bare path, which copies on two hosts share.
    viewKey: commentOwner
      ? `${diffCommentOwnerKey(commentOwner)}\0${scrollCacheKey}`
      : scrollCacheKey,
    worktreeId,
    worktreeRoot
  })
  const openAnnotationPopoverRef = useRef(review.openAnnotationPopover)
  const { tableOfContentsItems, navigateToTableOfContentsItem } = useRichMarkdownTableOfContents(
    showTableOfContents,
    content,
    scrollContainerRef
  )

  const fileOwner = {
    filePath,
    externalSshTargetId,
    runtimeEnvironmentId,
    worktreeId,
    worktreeRoot
  }
  const reconcileRoundTripRef = useRichMarkdownReconcileRoundTrip({
    codec,
    htmlSuperscriptLinkContext,
    ...fileOwner
  })

  const {
    serializeTimerRef,
    pendingEditGenerationRef,
    flushPendingSerialization,
    flushOnFocusLeave
  } = useRichMarkdownPendingSerialization({
    fileId,
    editorRef,
    lastCommittedMarkdownRef,
    originalSourceRef,
    baseCanonicalRef,
    onContentChangeRef,
    reconcileRoundTripRef
  })

  const interruptedNote = useCallback(
    () =>
      review.markdownComments.find((c) =>
        hasInterruptedNoteEdit(diffCommentEditKey(commentOwner, c.id), viewStateId)
      ),
    [commentOwner, review.markdownComments, viewStateId]
  )
  useLayoutEffect(() => {
    const note = interruptedNote()
    return note && rootRef.current
      ? cancelInterruptedNoteEditOnInput(rootRef.current, diffCommentEditKey(commentOwner, note.id))
      : undefined
  }, [commentOwner, interruptedNote])

  const editor = useRichMarkdownEditorInstance({
    codec,
    htmlSuperscriptLinkContext,
    content,
    filePath,
    scrollCacheKey,
    viewStateId,
    worktreeId,
    worktreeRoot,
    externalSshTargetId,
    runtimeEnvironmentId,
    isMac,
    richMarkdownSpellcheckEnabled,
    pageTitleMode,
    runtimeTarget,
    activateMarkdownLink,
    rootRef,
    editorRef,
    lastCommittedMarkdownRef,
    originalSourceRef,
    baseCanonicalRef,
    reconcileRoundTripRef,
    onContentChangeRef,
    onDirtyStateHintRef,
    onSaveRef,
    onOpenDocLinkRef,
    isEditingLinkRef,
    slashMenuRef: menu.slashMenuRef,
    filteredSlashCommandsRef: menu.filteredSlashCommandsRef,
    selectedCommandIndexRef: menu.selectedCommandIndexRef,
    docLinkMenuRef: menu.docLinkMenuRef,
    filteredDocLinkRowsRef: menu.filteredDocLinkRowsRef,
    selectedDocLinkIndexRef: menu.selectedDocLinkIndexRef,
    handleLocalImagePickRef,
    handleEmojiPickRef: menu.handleEmojiPickRef,
    typedEmptyOrderedListMarkerRef,
    cancelAutoFocusRef,
    autoFocusOwnerRef,
    fileId,
    serializeTimerRef,
    pendingEditGenerationRef,
    isInitializingRef,
    isApplyingProgrammaticUpdateRef,
    markdownCommentsRef: review.markdownCommentsRef,
    markdownSourceLineOffsetRef: review.markdownSourceLineOffsetRef,
    flushPendingSerialization,
    openSearchRef,
    openAnnotationPopoverRef,
    syncAnnotationTarget: review.syncAnnotationTarget,
    clearAnnotationTarget: review.clearAnnotationTarget,
    reopenInterruptedNote: () => {
      const explicitOpen =
        focusRequest?.viewStateId === viewStateId && focusRequest.expiresAt > Date.now()
      if (pendingAnchor || explicitOpen || !interruptedNote()) {
        return false
      }
      // Only explicit navigation should center the note after the user has scrolled.
      review.setReviewRailOpen(true)
      return true
    },
    scrollRichMarkdownReviewNoteCardIntoView: review.scrollRichMarkdownReviewNoteCardIntoView,
    setIsEditingLink,
    setLinkBubble,
    setSelectedCommandIndex: menu.setSelectedCommandIndex,
    setSelectedDocLinkIndex: menu.setSelectedDocLinkIndex,
    setSlashMenu: menu.setSlashMenu,
    setDocLinkMenu: menu.setDocLinkMenu
  })

  const { bindRoot, bindContainer } = useRichMarkdownViewport(
    editor,
    scrollCacheKey,
    rootRef,
    scrollContainerRef
  )
  const { clearTransientReviewState } = review
  const setRootElement = useCallback(
    (node: HTMLDivElement | null) => {
      bindRoot(node)
      setRootElementState(node)
      if (node === null) {
        // Release root-owned transient resources on detach instead of waiting for passive cleanup.
        clearTransientReviewState()
        cancelAutoFocusRef.current?.()
        cancelAutoFocusRef.current = null
        window.api.ui.setMarkdownEditorFocused(false)
      }
    },
    [clearTransientReviewState, bindRoot]
  )

  const autoFocusTarget = { editor, rootRef, cancelAutoFocusRef }
  useRichMarkdownPendingFocus({ ...autoFocusTarget, fileId, viewStateId, worktreeId })
  useRichMarkdownPendingAnchor({ ...autoFocusTarget, pendingAnchor, onPendingAnchorSettled })

  // useEditor does not rerender per transaction; subscribe to citation selection so aria status follows NodeSelections.
  const selectedCitationStatus = useEditorState({
    editor,
    selector: (snapshot) =>
      getSelectedHtmlSuperscriptLinkStatus(snapshot.editor, htmlSuperscriptLinkContext)
  })
  const pageStartersVisible = useRichMarkdownPageStartersVisible(editor, pageTitleMode)
  useRichMarkdownSpellcheckAttribute(editor, richMarkdownSpellcheckEnabled)

  useEditorScrollRestore(scrollContainerRef, scrollCacheKey, editor)
  useRichMarkdownSelectionSnapshot(editor, scrollCacheKey, fileId, viewStateId)

  useModifierHeldClass(rootRef, isMac)

  useRichMarkdownReviewEditorEffects({
    canAnnotateRichMarkdown: review.canAnnotateRichMarkdown,
    content,
    editor,
    markdownComments: review.markdownComments,
    markdownSourceLineOffset,
    reopenKeptAnnotation: review.reopenKeptAnnotation,
    scrollContainerRef,
    syncAnnotationTarget: review.syncAnnotationTarget
  })

  useRichMarkdownProgrammaticSync({
    codec,
    content,
    docLinkMenuSetter: menu.setDocLinkMenu,
    editor,
    fileId,
    filePath,
    externalSshTargetId,
    isApplyingProgrammaticUpdateRef,
    lastCommittedMarkdownRef,
    onContentChangeRef,
    originalSourceRef,
    baseCanonicalRef,
    markdownDocuments,
    rootRef,
    runtimeTarget,
    serializeTimerRef,
    pendingEditGenerationRef,
    slashMenuSetter: menu.setSlashMenu,
    worktreeId,
    worktreeRoot
  })

  const handleLocalImagePick = useLocalImagePick(editor, filePath, worktreeId, runtimeEnvironmentId)
  const {
    handleLinkSave,
    handleLinkRemove,
    handleLinkEditCancel,
    toggleLinkFromToolbar,
    cancelHoverBubble,
    onBubblePointerEnter,
    onBubblePointerLeave
  } = useLinkBubble(editor, rootRef, linkBubble, isEditingLink, setLinkBubble, setIsEditingLink)

  useEffect(() => {
    return window.api.ui.onRichMarkdownContextCommand((payload) => {
      const ed = editorRef.current
      if (
        !ed ||
        isRichMarkdownTableContextCommand(payload.command) ||
        !isRichMarkdownContextCommandTarget(payload, rootRef.current)
      ) {
        return
      }

      runRichMarkdownContextCommand({
        payload,
        editor: ed,
        toggleLink: toggleLinkFromToolbar,
        pickImage: handleLocalImagePick
      })
    })
  }, [handleLocalImagePick, toggleLinkFromToolbar])

  const search = useRichMarkdownSearch({ editor, rootRef, scrollContainerRef })
  // Refresh callbacks before paint so ProseMirror handlers cannot observe a passive-effect delay.
  useLayoutEffect(() => {
    onContentChangeRef.current = onContentChange
    onDirtyStateHintRef.current = onDirtyStateHint
    onSaveRef.current = onSave
    onOpenDocLinkRef.current = onOpenDocLink
    isEditingLinkRef.current = isEditingLink
    openAnnotationPopoverRef.current = review.openAnnotationPopover
    handleLocalImagePickRef.current = handleLocalImagePick
    openSearchRef.current = search.openSearch
  })

  return (
    <RichMarkdownEditorSurface
      scrollCacheKey={scrollCacheKey}
      commentOwner={commentOwner}
      editor={editor}
      editorFontZoomLevel={editorFontZoomLevel}
      rootElement={rootElement}
      rootRef={setRootElement}
      onFocusLeave={flushOnFocusLeave}
      scrollContainerRef={scrollContainerRef}
      scrollContainerCallbackRef={bindContainer}
      headerSlot={headerSlot}
      hasPageStarters={pageStartersVisible}
      pageStartersSlot={
        pageTitleMode ? (
          <RichMarkdownPageStarters
            editor={editor}
            codec={codec}
            visible={pageStartersVisible}
            owner={{ ...fileOwner, fileId, relativePath, operationProvenance }}
            flushPendingSerialization={flushPendingSerialization}
            onApplyRawMarkdownDocument={onApplyRawMarkdownDocument}
          />
        ) : null
      }
      reviewRailExpanded={review.reviewRailExpanded}
      reviewRailVisible={review.reviewRailVisible}
      notePositions={review.notePositions}
      activeReviewCommentId={review.activeReviewCommentId}
      attentionReviewCommentId={review.attentionReviewCommentId}
      copiedReviewNoteId={review.copiedReviewNoteId}
      markdownReviewContent={markdownReviewContent}
      worktreeId={worktreeId}
      filePath={filePath}
      markdownComments={review.markdownComments}
      reviewRailOpen={review.reviewRailOpen}
      unsentMarkdownReviewScope={review.unsentMarkdownReviewScope}
      linkBubble={linkBubble}
      isEditingLink={isEditingLink}
      slashMenu={menu.slashMenu}
      filteredSlashCommands={menu.filteredSlashCommands}
      selectedCommandIndex={menu.selectedCommandIndex}
      emojiMenu={menu.emojiMenu}
      docLinkMenu={menu.docLinkMenu}
      docLinkRows={menu.docLinkRows}
      docLinkTotalMatches={menu.docLinkTotalMatches}
      selectedDocLinkIndex={menu.selectedDocLinkIndex}
      annotationTarget={review.annotationTarget}
      annotationPopover={review.annotationPopover}
      markdownSourceLineOffset={markdownSourceLineOffset}
      tableOfContentsItems={tableOfContentsItems}
      showTableOfContents={showTableOfContents}
      searchState={search.searchState}
      searchActions={search.searchActions}
      citationStatus={
        selectedCitationStatus
          ? formatSelectedHtmlSuperscriptLinkStatus(selectedCitationStatus, t)
          : ''
      }
      linkBubbleOwnerId={codec.transport.key}
      linkBubbleActions={{
        dismissLinkBubble: () => {
          cancelHoverBubble()
          setLinkBubble(null)
          setIsEditingLink(false)
        },
        handleLinkSave,
        handleLinkRemove,
        handleLinkEditCancel,
        onBubblePointerEnter,
        onBubblePointerLeave,
        setIsEditingLink
      }}
      onToggleLink={toggleLinkFromToolbar}
      onImagePick={handleLocalImagePick}
      onEmojiPick={menu.openEmojiMenu}
      onCloseEmojiMenu={() => menu.setEmojiMenu(null)}
      onCloseSlashMenu={() => menu.setSlashMenu(null)}
      onCloseDocLinkMenu={() => menu.setDocLinkMenu(null)}
      onAnnotationBodyChange={review.onAnnotationBodyChange}
      onOpenAnnotationPopover={review.openAnnotationPopover}
      onCancelAnnotationPopover={() => {
        review.setAnnotationPopover(null)
        review.clearAnnotationHighlight()
      }}
      onSubmitAnnotation={review.submitAnnotation}
      onCopyReviewNotes={() => void review.handleCopyMarkdownReviewNotes()}
      onCopyReviewNote={(note) => void review.handleCopyMarkdownReviewNote(note)}
      onToggleReviewRail={() => review.setReviewRailOpen((open) => !open)}
      onReviewNotesDelivered={(notes) =>
        void (commentOwner && clearDeliveredDiffComments(commentOwner, notes))
      }
      onReviewNoteSourceClick={review.scrollRichMarkdownReviewNoteSourceIntoView}
      onDeleteReviewComment={(commentId) =>
        void (commentOwner && deleteDiffComment(commentOwner, commentId))
      }
      onSubmitReviewCommentEdit={(commentId, body) =>
        commentOwner ? updateDiffComment(commentOwner, commentId, body) : Promise.resolve(false)
      }
      onReviewNoteContentResize={review.syncNotePositions}
      onNavigateTableOfContentsItem={navigateToTableOfContentsItem}
      onCloseTableOfContents={onCloseTableOfContents}
    />
  )
}
