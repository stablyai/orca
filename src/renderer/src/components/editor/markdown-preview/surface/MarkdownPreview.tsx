import { useCallback, useRef } from 'react'
import { VIRTUALIZED_SCROLL_ANCHOR_RECORD_EVENT } from '@/lib/list-interaction/virtualized-scrolling/useVirtualizedScrollAnchor'
import type { MarkdownDocument } from '#shared/file-listing/file-document'
import { MarkdownPreviewSurface } from './MarkdownPreviewSurface'
import { useViewerPendingFocus } from '../../commands/use-viewer-pending-focus'
import type { MarkdownPreviewProps } from '../render-tree/markdown-preview-types'
import { useMarkdownPreviewAnnotationRenderers } from '../review/use-markdown-preview-annotation-renderers'
import { MarkdownPreviewAnnotationContext } from '../review/markdown-preview-annotation-context'
import { MarkdownPreviewTableFileScope } from '../render-tree/MarkdownPreviewTable'
import {
  MarkdownPreviewDocIndexContext,
  useMarkdownPreviewComponents
} from '../render-tree/use-markdown-preview-components'
import { MarkdownPreviewImageContext } from '../render-tree/MarkdownPreviewImage'
import { useMarkdownPreviewFoundation } from './use-markdown-preview-foundation'
import { useMarkdownPreviewOpenNote } from '../review/use-markdown-preview-open-note'
import { diffCommentOwnerKey } from '@/store/slices/diff-comments/diff-comment-owner'
import { useMarkdownPreviewReviewActions } from '../review/use-markdown-preview-review-actions'
import { exceedsMarkdownRichModeSizeLimit } from '../../markdown/render-mode/markdown-rich-size-limit'
import { useMarkdownPreviewDocument } from '../document-worker/use-markdown-preview-document'
import { useMarkdownPreviewDocumentSearch } from '../search/use-markdown-preview-document-search'
import type { VirtualMarkdownPreviewNavigation } from '../viewport/use-markdown-preview-navigation'
import { useMarkdownPreviewViewport } from '../viewport/use-markdown-preview-viewport'
import { readMarkdownPreviewChatSelection } from '../review/markdown-preview-chat-selection'
import { SelectionAddToChatPopover } from '../../../native-chat/selection-quotes/SelectionAddToChatPopover'
import { openAddToChatMenuAt } from '../../../native-chat/selection-quotes/add-to-chat-point-menu'
import { formatNativeChatQuote } from '#shared/native-chat/input/quotes/native-chat-quote-selection'

const EMPTY_MARKDOWN_DOCUMENTS: MarkdownDocument[] = []

export default function MarkdownPreview({
  content,
  filePath,
  sourceFileId = null,
  sourceWorktreeId = null,
  sourceRelativePath = null,
  sourceRuntimeEnvironmentId = undefined,
  scrollCacheKey,
  focusPane = null,
  initialAnchor = null,
  onInitialAnchorSettled,
  showTableOfContents = false,
  onCloseTableOfContents,
  markdownDocuments = EMPTY_MARKDOWN_DOCUMENTS,
  onOpenDocument,
  markdownAnnotationsEnabled = false
}: MarkdownPreviewProps): React.JSX.Element {
  const incomingLargePreview = exceedsMarkdownRichModeSizeLimit(content)
  const largeNavigationRef = useRef<VirtualMarkdownPreviewNavigation | null>(null)
  const documentFoundation = useMarkdownPreviewFoundation({
    content,
    filePath,
    sourceFileId,
    sourceWorktreeId,
    sourceRuntimeEnvironmentId,
    showTableOfContents,
    markdownDocuments,
    markdownAnnotationsEnabled,
    largePreview: incomingLargePreview
  })
  const { rootRef, commentOwner, renderedContent } = documentFoundation
  useViewerPendingFocus(focusPane, rootRef)
  const largePreview = exceedsMarkdownRichModeSizeLimit(renderedContent)
  const recordBeforeSwap = useCallback(() => {
    rootRef.current?.dispatchEvent(new Event(VIRTUALIZED_SCROLL_ANCHOR_RECORD_EVENT))
  }, [rootRef])
  const documentState = useMarkdownPreviewDocument(renderedContent, largePreview, recordBeforeSwap)
  const displayedContent =
    documentState.status === 'ready' ? documentState.content : renderedContent
  const openNote = useMarkdownPreviewOpenNote({
    noteKey: `markdown-preview-note:${scrollCacheKey}:${commentOwner ? diffCommentOwnerKey(commentOwner) : ''}`,
    displayedContent,
    rootRef,
    largePreview
  })
  const foundation = { ...documentFoundation, ...openNote }
  const annotationsEnabled = markdownAnnotationsEnabled && !documentState.refreshing
  const largeDocument = documentState.status === 'ready' ? documentState.document : null
  const largeClient = documentState.status === 'ready' ? documentState.client : null
  const documentSearch = useMarkdownPreviewDocumentSearch(largeClient, foundation, largePreview)
  const viewport = useMarkdownPreviewViewport({
    foundation,
    scrollCacheKey,
    initialAnchor,
    onInitialAnchorSettled,
    content,
    markdownAnnotationsEnabled: annotationsEnabled,
    largePreview,
    largeDocument,
    largeNavigationRef
  })
  const reviewActions = useMarkdownPreviewReviewActions({
    foundation,
    viewport,
    displayedContent,
    markdownAnnotationsEnabled
  })
  const annotationRenderers = useMarkdownPreviewAnnotationRenderers({
    foundation: { ...foundation, renderedContent: displayedContent },
    reviewActions,
    filePath,
    content: displayedContent,
    markdownAnnotationsEnabled
  })
  const { components, previewImageContext } = useMarkdownPreviewComponents({
    foundation,
    viewport,
    filePath,
    scrollCacheKey,
    onOpenDocument
  })

  // The open file's own workspace and path, so folder workspaces get the action too.
  const chatWorktreeId = sourceWorktreeId
  const chatRelativePath = sourceRelativePath

  // Include host/workspace identity so identically pathed files on different hosts keep separate widths.
  const tableScopeKey = JSON.stringify([
    sourceRuntimeEnvironmentId ?? null,
    sourceWorktreeId ?? null,
    sourceFileId ?? null,
    filePath
  ])

  return (
    <MarkdownPreviewAnnotationContext value={annotationRenderers}>
      <MarkdownPreviewTableFileScope filePath={tableScopeKey}>
        <MarkdownPreviewImageContext value={previewImageContext}>
          <MarkdownPreviewDocIndexContext value={foundation.markdownDocumentIndex}>
            <MarkdownPreviewSurface
              largePreview={largePreview}
              documentState={documentState}
              documentSearch={documentSearch}
              largeNavigationRef={largeNavigationRef}
              scrollCacheKey={scrollCacheKey}
              foundation={foundation}
              viewport={viewport}
              reviewActions={reviewActions}
              components={components}
              filePath={filePath}
              showTableOfContents={showTableOfContents}
              onCloseTableOfContents={onCloseTableOfContents}
            />
          </MarkdownPreviewDocIndexContext>
        </MarkdownPreviewImageContext>
      </MarkdownPreviewTableFileScope>
      <SelectionAddToChatPopover
        rootRef={foundation.rootRef}
        enabled={chatWorktreeId !== null && chatRelativePath !== null}
        readQuotable={(root) =>
          chatRelativePath === null
            ? null
            : readMarkdownPreviewChatSelection(root, displayedContent, chatRelativePath)
        }
        onAdd={(text, button) =>
          chatWorktreeId &&
          openAddToChatMenuAt({
            worktreeId: chatWorktreeId,
            quote: formatNativeChatQuote(text),
            file:
              chatRelativePath === null
                ? undefined
                : {
                    path: chatRelativePath,
                    // The selection's text starts with the path it was read under.
                    quoteAs: (path) =>
                      formatNativeChatQuote(`${path}${text.slice(chatRelativePath.length)}`)
                  },
            launchSource: 'native_chat',
            x: button.left,
            y: button.bottom
          })
        }
      />
    </MarkdownPreviewAnnotationContext>
  )
}
