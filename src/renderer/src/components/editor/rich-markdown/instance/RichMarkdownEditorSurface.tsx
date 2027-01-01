import type { DiffCommentOwner } from '@/store/slices/diff-comments/diff-comment-owner'
import type React from 'react'
import 'katex/dist/katex.min.css'
import '@/assets/rich-markdown-editor.css'
import { EditorContent } from '@tiptap/react'
import type { Editor } from '@tiptap/react'
import { RichMarkdownTableOfContentsCollapse } from '../viewport/RichMarkdownTableOfContentsCollapse'
import { useRichMarkdownCodeWrap } from '../code-blocks/rich-markdown-code-wrap'
import { RichMarkdownEditorShell } from './RichMarkdownEditorShell'
import { RichMarkdownToolbar } from '../commands/RichMarkdownToolbar'
import { RichMarkdownSearchBar } from '../search/RichMarkdownSearchBar'
import { RichMarkdownSlashMenu } from '../commands/RichMarkdownSlashMenu'
import { RichMarkdownDocLinkMenu } from '../doc-links/RichMarkdownDocLinkMenu'
import { RichMarkdownEmojiMenu } from '../completion-popovers/RichMarkdownEmojiMenu'
import { RichMarkdownMathField } from '../completion-popovers/RichMarkdownMathField'
import { RichMarkdownLinkBubble, type LinkBubbleState } from '../links/RichMarkdownLinkBubble'
import { MarkdownTableOfContentsPanel } from '../../markdown/navigation/MarkdownTableOfContentsPanel'
import { RichMarkdownAnnotationOverlay } from '../review/RichMarkdownAnnotationOverlay'
import { RichMarkdownReviewNoteLayer } from '../review/RichMarkdownReviewNoteLayer'
import { RichMarkdownReviewRailActions } from '../review/RichMarkdownReviewRailActions'
import { RichMarkdownTableControls } from '../tables/RichMarkdownTableControls'
import type { DocLinkMenuRow, DocLinkMenuState } from '../doc-links/rich-markdown-commands'
import type {
  SlashCommand,
  SlashMenuState
} from '../commands/rich-markdown-slash-command-primitives'
import type { MarkdownTocItem } from '../../markdown/navigation/markdown-table-of-contents'
import type { NotesSendMenuScope } from '../../review-note-delivery/NotesSendMenu'
import type { MarkdownReviewNote } from '@/lib/editor/markdown/review-notes/markdown-review-notes'
import type { RichMarkdownAnnotationTarget } from '../review/rich-markdown-review-annotations'
import type { RichMarkdownReviewNotePosition } from '../review/rich-markdown-review-note-layout'
import type { DiffComment } from '#shared/file-review/diff-comment-types'
import { focusRichMarkdownEditorFromSearch } from '../search/rich-markdown-search-focus'

function shouldFocusEmptyEditorFromSurfaceClick(
  event: React.MouseEvent<HTMLDivElement>,
  editor: Editor | null,
  hasStarters: boolean
): boolean {
  const target = event.target
  if (
    (!editor?.isEmpty && !hasStarters) ||
    event.button !== 0 ||
    !(target instanceof Element) ||
    (hasStarters && !editor?.isEmpty && target.closest('.ProseMirror'))
  ) {
    return false
  }
  return !target.closest('.rich-markdown-editor-shell button, .rich-markdown-editor-shell input')
}

type RichMarkdownEditorSurfaceProps = {
  scrollCacheKey: string
  editor: Editor | null
  editorFontZoomLevel: number
  rootElement: HTMLDivElement | null
  rootRef: (node: HTMLDivElement | null) => void
  onFocusLeave: (event: React.FocusEvent<HTMLDivElement>) => void
  scrollContainerRef: React.RefObject<HTMLDivElement | null>
  scrollContainerCallbackRef: (node: HTMLDivElement | null) => void
  headerSlot?: React.ReactNode
  pageStartersSlot?: React.ReactNode
  hasPageStarters?: boolean
  reviewRailExpanded: boolean
  reviewRailVisible: boolean
  notePositions: RichMarkdownReviewNotePosition[]
  activeReviewCommentId: string | null
  attentionReviewCommentId: string | null
  copiedReviewNoteId: string | null
  markdownReviewContent: string
  commentOwner: DiffCommentOwner | null
  worktreeId: string
  filePath: string
  markdownComments: readonly DiffComment[]
  reviewRailOpen: boolean
  unsentMarkdownReviewScope: NotesSendMenuScope<MarkdownReviewNote>[]
  linkBubble: LinkBubbleState | null
  isEditingLink: boolean
  slashMenu: SlashMenuState | null
  filteredSlashCommands: SlashCommand[]
  selectedCommandIndex: number
  emojiMenu: { left: number; top: number } | null
  docLinkMenu: DocLinkMenuState | null
  docLinkRows: DocLinkMenuRow[]
  docLinkTotalMatches: number
  selectedDocLinkIndex: number
  annotationTarget: RichMarkdownAnnotationTarget | null
  annotationPopover: RichMarkdownAnnotationTarget | null
  markdownSourceLineOffset: number
  tableOfContentsItems: MarkdownTocItem[]
  showTableOfContents: boolean
  searchState: {
    activeMatchIndex: number
    isReplaceMode: boolean
    isSearchOpen: boolean
    matchCase: boolean
    matchCount: number
    replaceQuery: string
    replaceDisabled: boolean
    searchQuery: string
    searchInputRef: React.RefObject<HTMLInputElement | null>
    wholeWord: boolean
  }
  searchActions: {
    closeSearch: () => void
    moveToMatch: (direction: 1 | -1) => void
    replaceAllMatches: () => void
    replaceCurrentMatch: () => void
    setReplaceQuery: (query: string) => void
    setSearchQuery: (query: string) => void
    toggleMatchCase: () => void
    toggleReplaceMode: () => void
    toggleWholeWord: () => void
  }
  citationStatus: string
  linkBubbleOwnerId: string
  linkBubbleActions: {
    dismissLinkBubble: () => void
    handleLinkSave: (href: string) => void
    handleLinkRemove: () => void
    handleLinkEditCancel: () => void
    onBubblePointerEnter: React.PointerEventHandler<HTMLDivElement>
    onBubblePointerLeave: React.PointerEventHandler<HTMLDivElement>
    setIsEditingLink: (editing: boolean) => void
  }
  onToggleLink: () => void
  onImagePick: () => void
  onEmojiPick: (menu: SlashMenuState) => void
  onCloseEmojiMenu: () => void
  onCloseSlashMenu: () => void
  onCloseDocLinkMenu: () => void
  onOpenAnnotationPopover: () => void
  onAnnotationBodyChange: (body: string) => void
  onCancelAnnotationPopover: () => void
  onSubmitAnnotation: (body: string) => Promise<void>
  onCopyReviewNotes: () => void
  onCopyReviewNote: (note: MarkdownReviewNote) => void
  onToggleReviewRail: () => void
  onReviewNotesDelivered: (notes: readonly MarkdownReviewNote[]) => void
  onReviewNoteSourceClick: (comment: DiffComment) => void
  onDeleteReviewComment: (commentId: string) => void
  onSubmitReviewCommentEdit: (commentId: string, body: string) => Promise<boolean>
  onReviewNoteContentResize: () => void
  onNavigateTableOfContentsItem: (id: string) => void
  onCloseTableOfContents?: () => void
}

export function RichMarkdownEditorSurface({
  editor,
  editorFontZoomLevel,
  rootElement,
  rootRef,
  onFocusLeave,
  scrollContainerRef,
  scrollContainerCallbackRef,
  headerSlot,
  pageStartersSlot,
  hasPageStarters = false,
  reviewRailExpanded,
  reviewRailVisible,
  notePositions,
  activeReviewCommentId,
  attentionReviewCommentId,
  copiedReviewNoteId,
  markdownReviewContent,
  commentOwner,
  worktreeId,
  filePath,
  markdownComments,
  reviewRailOpen,
  unsentMarkdownReviewScope,
  linkBubble,
  isEditingLink,
  slashMenu,
  filteredSlashCommands,
  selectedCommandIndex,
  emojiMenu,
  docLinkMenu,
  docLinkRows,
  docLinkTotalMatches,
  selectedDocLinkIndex,
  annotationTarget,
  annotationPopover,
  markdownSourceLineOffset,
  tableOfContentsItems,
  showTableOfContents,
  searchState,
  searchActions,
  citationStatus,
  linkBubbleOwnerId,
  linkBubbleActions,
  onToggleLink,
  onImagePick,
  onEmojiPick,
  onCloseEmojiMenu,
  onCloseSlashMenu,
  onCloseDocLinkMenu,
  onOpenAnnotationPopover,
  onAnnotationBodyChange,
  onCancelAnnotationPopover,
  onSubmitAnnotation,
  onCopyReviewNotes,
  onCopyReviewNote,
  onToggleReviewRail,
  onReviewNotesDelivered,
  onReviewNoteSourceClick,
  onDeleteReviewComment,
  onSubmitReviewCommentEdit,
  onReviewNoteContentResize,
  onNavigateTableOfContentsItem,
  onCloseTableOfContents,
  scrollCacheKey
}: RichMarkdownEditorSurfaceProps): React.JSX.Element {
  const wrapCode = useRichMarkdownCodeWrap(editor)
  return (
    <div className="rich-markdown-editor-layout" data-wrap-code={wrapCode}>
      <RichMarkdownTableOfContentsCollapse
        open={showTableOfContents}
        editor={editor}
        scrollContainerRef={scrollContainerRef}
      >
        <MarkdownTableOfContentsPanel
          key={scrollCacheKey}
          stateKey={scrollCacheKey}
          itemsReady={showTableOfContents}
          items={tableOfContentsItems}
          onClose={onCloseTableOfContents ?? (() => {})}
          onNavigate={onNavigateTableOfContentsItem}
        />
      </RichMarkdownTableOfContentsCollapse>
      <RichMarkdownEditorShell
        editor={editor}
        editorFontZoomLevel={editorFontZoomLevel}
        rootRef={rootRef}
        onFocusLeave={onFocusLeave}
        scrollContainerRef={scrollContainerRef}
        reviewRailExpanded={reviewRailExpanded}
        hasPageStarters={hasPageStarters}
        annotationPopoverFrom={annotationPopover?.from}
      >
        <RichMarkdownToolbar
          editor={editor}
          onToggleLink={onToggleLink}
          onImagePick={onImagePick}
        />
        {headerSlot}
        <div className="relative min-h-0 flex-1">
          <div
            ref={scrollContainerCallbackRef}
            // Image layout must not anchor-scroll over the restored tab position.
            // A zero translation reduces KaTeX hit testing without forcing a compositor layer.
            className="relative h-full overflow-auto scrollbar-editor has-[.katex]:translate-0 [overflow-anchor:none]"
            onMouseDown={(event) => {
              focusRichMarkdownEditorFromSearch(event.nativeEvent, editor?.view ?? null)
              if (!shouldFocusEmptyEditorFromSurfaceClick(event, editor, hasPageStarters)) {
                return
              }
              // Blank notes have no native caret line box; still allow clicking empty document space to focus.
              event.preventDefault()
              editor?.commands.focus(hasPageStarters ? undefined : 'start')
            }}
          >
            <EditorContent className="h-full rich-markdown-editor-content" editor={editor} />
            {pageStartersSlot}
            <RichMarkdownTableControls editor={editor} scrollContainerRef={scrollContainerRef} />
            {reviewRailVisible && notePositions.length > 0 ? (
              <RichMarkdownReviewNoteLayer
                owner={commentOwner}
                positions={notePositions}
                activeCommentId={activeReviewCommentId}
                attentionCommentId={attentionReviewCommentId}
                copiedCommentId={copiedReviewNoteId}
                markdownReviewContent={markdownReviewContent}
                worktreeId={worktreeId}
                filePath={filePath}
                onCopyNote={onCopyReviewNote}
                onScrollSourceIntoView={onReviewNoteSourceClick}
                onDeleteComment={onDeleteReviewComment}
                onSubmitEdit={onSubmitReviewCommentEdit}
                onContentResize={onReviewNoteContentResize}
                onDelivered={onReviewNotesDelivered}
              />
            ) : null}
          </div>
          <RichMarkdownSearchBar
            activeMatchIndex={searchState.activeMatchIndex}
            isOpen={searchState.isSearchOpen}
            isReplaceMode={searchState.isReplaceMode}
            matchCase={searchState.matchCase}
            matchCount={searchState.matchCount}
            query={searchState.searchQuery}
            replaceQuery={searchState.replaceQuery}
            replaceDisabled={searchState.replaceDisabled}
            searchInputRef={searchState.searchInputRef}
            wholeWord={searchState.wholeWord}
            onClose={searchActions.closeSearch}
            onMoveToMatch={searchActions.moveToMatch}
            onQueryChange={searchActions.setSearchQuery}
            onReplaceAll={searchActions.replaceAllMatches}
            onReplaceCurrent={searchActions.replaceCurrentMatch}
            onReplaceQueryChange={searchActions.setReplaceQuery}
            onToggleMatchCase={searchActions.toggleMatchCase}
            onToggleReplaceMode={searchActions.toggleReplaceMode}
            onToggleWholeWord={searchActions.toggleWholeWord}
          />
        </div>
        {linkBubble ? (
          <RichMarkdownLinkBubble
            anchorElement={rootElement}
            linkBubble={linkBubble}
            isEditing={isEditingLink}
            onDismiss={linkBubbleActions.dismissLinkBubble}
            portalToDocument
            onSave={linkBubbleActions.handleLinkSave}
            onRemove={linkBubbleActions.handleLinkRemove}
            onEditStart={() => linkBubbleActions.setIsEditingLink(true)}
            onEditCancel={linkBubbleActions.handleLinkEditCancel}
            onPointerEnter={linkBubbleActions.onBubblePointerEnter}
            onPointerLeave={linkBubbleActions.onBubblePointerLeave}
            ownerId={linkBubbleOwnerId}
          />
        ) : null}
        <span className="sr-only" role="status" aria-live="polite">
          {citationStatus}
        </span>
        {slashMenu ? (
          <RichMarkdownSlashMenu
            editor={editor}
            slashMenu={slashMenu}
            filteredCommands={filteredSlashCommands}
            selectedIndex={selectedCommandIndex}
            onImagePick={onImagePick}
            onEmojiPick={() => onEmojiPick(slashMenu)}
            onClose={onCloseSlashMenu}
          />
        ) : null}
        {emojiMenu ? (
          <RichMarkdownEmojiMenu
            editor={editor}
            anchorElement={rootElement}
            left={emojiMenu.left}
            top={emojiMenu.top}
            onClose={onCloseEmojiMenu}
          />
        ) : null}
        <RichMarkdownMathField editor={editor} rootElement={rootElement} />
        {docLinkMenu ? (
          <RichMarkdownDocLinkMenu
            editor={editor}
            menu={docLinkMenu}
            rows={docLinkRows}
            totalMatches={docLinkTotalMatches}
            selectedIndex={selectedDocLinkIndex}
            onClose={onCloseDocLinkMenu}
          />
        ) : null}
        <RichMarkdownAnnotationOverlay
          target={annotationTarget}
          popover={annotationPopover}
          onBodyChange={onAnnotationBodyChange}
          markdownSourceLineOffset={markdownSourceLineOffset}
          onOpenPopover={onOpenAnnotationPopover}
          onCancelPopover={onCancelAnnotationPopover}
          onSubmit={onSubmitAnnotation}
        />
        <RichMarkdownReviewRailActions
          owner={commentOwner}
          worktreeId={worktreeId}
          filePath={filePath}
          notes={markdownComments}
          railOpen={reviewRailOpen}
          unsentScope={unsentMarkdownReviewScope}
          onToggleRail={onToggleReviewRail}
          onCopyNotes={onCopyReviewNotes}
          onDelivered={onReviewNotesDelivered}
        />
      </RichMarkdownEditorShell>
    </div>
  )
}
