import { Loader2 } from 'lucide-react'
import 'katex/dist/katex.min.css'
import '@/assets/markdown-preview.css'
import { useCallback, useMemo, useState, type RefObject } from 'react'
import { Collapse, HorizontalCollapse } from '@/components/ui/collapse'
import { parseMarkdownDocLinkHref } from '../../markdown/documents/markdown-doc-links'
import { extractFrontMatter } from '../../../../../../shared/markdown/markdown-front-matter'
import { markdownFrontMatterInner } from '../../markdown/source-scanning/markdown-frontmatter'
import {
  RichMarkdownLinkBubble,
  type LinkBubbleState
} from '../../rich-markdown/links/RichMarkdownLinkBubble'
import {
  measureHoveredLinkBubblePosition,
  useMarkdownLinkHoverBubble
} from '../../rich-markdown/links/use-markdown-link-hover-bubble'
import { VirtualMarkdownPreviewBody } from '../viewport/VirtualMarkdownPreviewBody'
import type { VirtualMarkdownPreviewNavigation } from '../viewport/use-markdown-preview-navigation'
import type { useMarkdownPreviewDocument } from '../document-worker/use-markdown-preview-document'
import type { useMarkdownPreviewDocumentSearch } from '../search/use-markdown-preview-document-search'
import type { Components } from 'react-markdown'
import { useTranslate } from '@/i18n/use-translate'
import { MarkdownTableOfContentsPanel } from '../../markdown/navigation/MarkdownTableOfContentsPanel'
import { useMarkdownPreviewCopy } from './use-markdown-preview-copy'
import { MarkdownPreviewBody } from '../render-tree/MarkdownPreviewBody'
import { useMarkdownCodeCssHighlights } from '@/lib/markdown/markdown-code-css-highlights'
import { MarkdownPreviewReviewToolbar } from '../review/MarkdownPreviewReviewToolbar'
import { MarkdownPreviewSearchBar } from '../search/MarkdownPreviewSearchBar'
import type { MarkdownPreviewFoundation } from './use-markdown-preview-foundation'
import type { MarkdownPreviewReviewActions } from '../review/use-markdown-preview-review-actions'
import type { MarkdownPreviewViewport } from '../viewport/use-markdown-preview-viewport'

export function MarkdownPreviewSurface({
  largePreview,
  documentState,
  documentSearch,
  largeNavigationRef,
  scrollCacheKey,
  foundation,
  viewport,
  reviewActions,
  components,
  filePath,
  sourceRelativePath,
  showTableOfContents,
  onCloseTableOfContents
}: {
  largePreview: boolean
  documentState: ReturnType<typeof useMarkdownPreviewDocument>
  documentSearch: ReturnType<typeof useMarkdownPreviewDocumentSearch>
  largeNavigationRef: RefObject<VirtualMarkdownPreviewNavigation | null>
  scrollCacheKey: string
  foundation: MarkdownPreviewFoundation
  viewport: MarkdownPreviewViewport
  reviewActions: MarkdownPreviewReviewActions
  components: Components
  filePath: string
  sourceRelativePath: string | null
  showTableOfContents: boolean
  onCloseTableOfContents?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const {
    isSearchOpen,
    canShowReviewTools,
    tableOfContentsItems,
    editorFontSize,
    isDark,
    bodyRef,
    frontmatterVisible,
    renderedContent
  } = foundation

  const [bodyElement, setBodyElement] = useState<HTMLDivElement | null>(null)
  const [linkBubble, setLinkBubble] = useState<LinkBubbleState | null>(null)
  const setBodyContainerRef = useCallback(
    (node: HTMLDivElement | null) => {
      bodyRef.current = node
      setBodyElement(node)
    },
    [bodyRef]
  )
  const { cancelHoverBubble, onBubblePointerEnter, onBubblePointerLeave } =
    useMarkdownLinkHoverBubble({
      containerElement: bodyElement,
      isOpen: linkBubble !== null,
      findLinkElement: (target) => {
        const element =
          target instanceof Element ? target : target instanceof Node ? target.parentElement : null
        const anchor = element?.closest<HTMLAnchorElement>('a[href]')
        if (!anchor || !bodyElement?.contains(anchor)) {
          return null
        }
        const href = anchor.getAttribute('href') ?? ''
        if (!href || parseMarkdownDocLinkHref(href) !== null) {
          return null
        }
        return anchor
      },
      resolveLinkBubble: (linkElement, point) => {
        const href = linkElement.getAttribute('href') ?? ''
        if (!href) {
          return null
        }
        return {
          kind: 'html-superscript',
          href,
          copyEnabled: true,
          ...measureHoveredLinkBubblePosition(linkElement, point)
        }
      },
      setLinkBubble
    })

  const displayedContent =
    documentState.status === 'ready' ? documentState.content : renderedContent
  const { onContextMenu, copyMenu } = useMarkdownPreviewCopy(sourceRelativePath, displayedContent)
  useMarkdownCodeCssHighlights(
    bodyElement,
    bodyElement?.parentElement ?? foundation.rootRef.current,
    displayedContent
  )
  const frontMatter = useMemo(() => extractFrontMatter(displayedContent), [displayedContent])
  const frontMatterInner = useMemo(() => markdownFrontMatterInner(frontMatter), [frontMatter])

  const { navigateToTableOfContentsItem, setRootRef } = viewport

  return (
    <div className="markdown-preview-shell">
      <HorizontalCollapse
        open={showTableOfContents}
        className="min-h-0"
        innerClassName="flex min-h-0"
      >
        <MarkdownTableOfContentsPanel
          key={scrollCacheKey}
          stateKey={scrollCacheKey}
          itemsReady={showTableOfContents && (!largePreview || documentState.status === 'ready')}
          virtualized={largePreview}
          items={
            largePreview
              ? documentState.status === 'ready'
                ? documentState.document.toc
                : []
              : tableOfContentsItems
          }
          onClose={onCloseTableOfContents ?? (() => {})}
          onNavigate={navigateToTableOfContentsItem}
        />
      </HorizontalCollapse>
      <div className="relative min-h-0 min-w-0 flex-1">
        <div
          ref={setRootRef}
          tabIndex={0}
          style={{
            fontSize: `${editorFontSize}px`,
            overflowAnchor: largePreview ? 'none' : undefined
          }}
          // Why: blocks get annotation controls exactly when review tools show and a comment owner exists.
          // A zero translation reduces KaTeX hit testing without forcing a compositor layer.
          className={`markdown-preview h-full min-h-0 overflow-auto scrollbar-editor has-[.katex]:translate-0 ${isDark ? 'markdown-dark' : 'markdown-light'}${canShowReviewTools && foundation.commentOwner ? ' has-markdown-review-rail' : ''}`}
        >
          {canShowReviewTools ? (
            <div inert={documentState.refreshing || undefined}>
              <MarkdownPreviewReviewToolbar
                foundation={foundation}
                reviewActions={reviewActions}
                filePath={filePath}
              />
            </div>
          ) : null}
          {/* Why: OS page translation can replace react-owned text nodes and crash reconciliation. */}
          <div
            ref={setBodyContainerRef}
            onContextMenu={onContextMenu}
            className="markdown-body"
            translate="no"
            data-markdown-preview-incomplete={largePreview || undefined}
          >
            <Collapse open={Boolean(frontMatter && frontmatterVisible)}>
              {frontMatter ? (
                <div className="pb-4">
                  <div className="rounded border border-border/60 bg-muted/40 px-3 py-2">
                    <div className="mb-1 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                      {t('auto.components.editor.MarkdownPreview.2b2b31382c', 'Front Matter')}
                    </div>
                    <pre className="max-h-48 overflow-auto whitespace-pre-wrap text-xs text-muted-foreground font-mono scrollbar-editor">
                      {frontMatterInner}
                    </pre>
                  </div>
                </div>
              ) : null}
            </Collapse>
            {largePreview ? (
              <>
                <p className="relative text-xs text-muted-foreground">
                  {t(
                    'editor.markdownPreview.largeNotice',
                    'Large preview. Use source view to copy the complete document. PDF export is unavailable.'
                  )}
                  {documentState.refreshing ? (
                    <span
                      role={documentState.refreshError ? 'alert' : 'status'}
                      className="absolute inset-0 bg-background"
                    >
                      {documentState.refreshError
                        ? t(
                            'editor.markdownPreview.refreshFailed',
                            'Preview update failed. Showing the previous version; open source view for current content.'
                          )
                        : t('editor.markdownPreview.preparing', 'Preparing preview…')}
                    </span>
                  ) : null}
                </p>
                {documentState.status === 'ready' ? (
                  <VirtualMarkdownPreviewBody
                    inert={documentState.refreshing}
                    revision={documentState.revision}
                    document={documentState.document}
                    client={documentState.client}
                    components={components}
                    rootRef={foundation.rootRef}
                    bodyRef={bodyRef}
                    navigationRef={largeNavigationRef}
                    query={foundation.query}
                    matches={documentSearch.matches}
                    activeMatchIndex={foundation.activeMatchIndex}
                    searchInstance={foundation.searchInstanceRef.current}
                    scrollCacheKey={scrollCacheKey}
                    scrollMarks={foundation.scrollMarks}
                    activeAnnotationBlockKey={foundation.activeAnnotationBlockKey}
                  />
                ) : documentState.status === 'error' ? (
                  <p role="alert" className="text-sm text-muted-foreground">
                    {t(
                      'editor.markdownPreview.processingFailed',
                      'This document cannot be rendered within the preview limits. Open source view to read the complete file.'
                    )}
                  </p>
                ) : (
                  <p
                    role="status"
                    className="flex items-center gap-2 text-sm text-muted-foreground"
                  >
                    <Loader2 className="size-4 animate-spin" />
                    {t('editor.markdownPreview.preparing', 'Preparing preview…')}
                  </p>
                )}
              </>
            ) : (
              <MarkdownPreviewBody content={renderedContent} components={components} />
            )}
          </div>
        </div>
        {isSearchOpen ? (
          <MarkdownPreviewSearchBar
            searchFailed={documentSearch.failed}
            searchPending={documentSearch.pending}
            searchTruncated={documentSearch.truncated}
            foundation={foundation}
            viewport={viewport}
          />
        ) : null}
      </div>
      {copyMenu}
      {linkBubble ? (
        <RichMarkdownLinkBubble
          anchorElement={foundation.rootRef.current ?? bodyElement}
          linkBubble={linkBubble}
          isEditing={false}
          onDismiss={() => {
            cancelHoverBubble()
            setLinkBubble(null)
          }}
          onSave={() => {}}
          onRemove={() => {}}
          onEditStart={() => {}}
          onEditCancel={() => {}}
          onPointerEnter={onBubblePointerEnter}
          onPointerLeave={onBubblePointerLeave}
          portalToDocument
        />
      ) : null}
    </div>
  )
}
