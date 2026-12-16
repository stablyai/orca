import React, { useContext, useMemo } from 'react'
import type { Components } from 'react-markdown'
import type { MarkdownDocument } from '../../../../../../shared/file-listing/file-document'
import CodeBlockCopyButton from './CodeBlockCopyButton'
import {
  MarkdownPreviewImage,
  MarkdownPreviewImageContext,
  type MarkdownPreviewImageContextValue
} from './MarkdownPreviewImage'
import MermaidBlock from '../../diagrams/MermaidBlock'
import { useMermaidDiagramExpand } from '../../diagrams/use-mermaid-diagram-expand'
import {
  getMarkdownDocLinkAnchor,
  parseMarkdownDocLinkHref,
  resolveMarkdownDocLink
} from '../../markdown/documents/markdown-doc-links'
import {
  getMarkdownPreviewAnnotationQuote,
  getMarkdownPreviewBlockRange,
  hasMarkdownPreviewNestedBlock
} from '../review/markdown-preview-block-model'
import { cn } from '@/lib/class-names'
import { preventMiddleButtonDefault } from '@/components/tab-bar/strip/middle-button-default-guard'
import {
  handleMarkdownPreviewLinkAuxClick,
  handleMarkdownPreviewLinkClick,
  isMarkdownPreviewExternalHttpHref
} from '../links/markdown-preview-link-actions'
import { isMarkdownPreviewOpenModifier } from '../../markdown/link-routing/markdown-preview-links'
import { routeNativeChatHref } from '../../../../../../shared/native-chat/file-access/native-chat-href-routing'
import type { MarkdownPreviewProps, MarkdownPreviewPositionNode } from './markdown-preview-types'
import { useMarkdownPreviewAnnotations } from '../review/markdown-preview-annotation-context'
import type { MarkdownPreviewFoundation } from '../surface/use-markdown-preview-foundation'
import type { MarkdownPreviewViewport } from '../viewport/use-markdown-preview-viewport'
import { DocumentMarkdownImageCarousel } from '../../document-images/MarkdownImageCarousel'
import {
  hasMarkdownCarouselCodeClass,
  parseMarkdownImageCarousel
} from '../../../../../../shared/markdown/markdown-carousel'
import { getMarkdownPreviewTreeText } from './markdown-preview-tree-content'
import { MarkdownGitHubCallout } from '@/components/comment-markdown/markdown-github-callout'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { readGitHubCalloutKind } from '../../../../../../shared/github/markdown/github-callouts'
import { useTranslate } from '@/i18n/use-translate'

function hasMermaidCodeClass(value: unknown): boolean {
  return typeof value === 'string' && /language-mermaid/.test(value)
}

function mermaidLinkHref(event: React.MouseEvent): string | undefined {
  const link = event.target instanceof Element ? event.target.closest('a') : null
  if (!link || !event.currentTarget.contains(link)) {
    return undefined
  }
  return link.getAttribute('href') ?? link.getAttribute('xlink:href') ?? undefined
}

function annotatedHeading(
  Heading: 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6'
): NonNullable<Components['h1']> {
  return function MarkdownPreviewHeading({ node, children, ...props }) {
    const { wrapAnnotatedBlock } = useMarkdownPreviewAnnotations()
    return wrapAnnotatedBlock(
      Heading,
      node as MarkdownPreviewPositionNode,
      <Heading {...props} tabIndex={-1}>
        {children}
      </Heading>
    )
  }
}

// Why: review-note state reaches blocks through context; new component types would remount the
// whole document and reset its scroll position.
const annotatedBlockComponents = {
  pre: function MarkdownPreviewPre({ node, children, ...props }) {
    const { wrapAnnotatedBlock } = useMarkdownPreviewAnnotations()
    const { disableImages, imageContext, onModifierClick } = useContext(MarkdownPreviewImageContext)
    const code = node?.children.find((c) => c.type === 'element' && c.tagName === 'code')
    const classes =
      code?.type === 'element' && Array.isArray(code.properties.className)
        ? code.properties.className
        : []
    const images =
      !disableImages && code && classes.some(hasMarkdownCarouselCodeClass)
        ? parseMarkdownImageCarousel(getMarkdownPreviewTreeText(code))
        : null
    return wrapAnnotatedBlock(
      'pre',
      node,
      images ? (
        <DocumentMarkdownImageCarousel
          images={images}
          imageContext={imageContext}
          onModifierClick={onModifierClick}
        />
      ) : (
        <CodeBlockCopyButton {...props} wrapInPre={!classes.some(hasMermaidCodeClass)}>
          {children}
        </CodeBlockCopyButton>
      )
    )
  },
  img: MarkdownPreviewImage,
  p: function MarkdownPreviewParagraph({ node, children, ...props }) {
    const { wrapAnnotatedBlock } = useMarkdownPreviewAnnotations()
    return wrapAnnotatedBlock(
      'p',
      node as MarkdownPreviewPositionNode,
      <p {...props}>{children}</p>
    )
  },
  blockquote: function MarkdownPreviewBlockquote({ node, children, ...props }) {
    const { wrapAnnotatedBlock } = useMarkdownPreviewAnnotations()
    const calloutKind = readGitHubCalloutKind(node?.properties.dataCallout)
    return wrapAnnotatedBlock(
      'blockquote',
      node as MarkdownPreviewPositionNode,
      calloutKind ? (
        <MarkdownGitHubCallout kind={calloutKind}>{children}</MarkdownGitHubCallout>
      ) : (
        <blockquote {...props}>{children}</blockquote>
      )
    )
  },
  table: function MarkdownPreviewTable({ node, children, ...props }) {
    const { wrapAnnotatedBlock } = useMarkdownPreviewAnnotations()
    return wrapAnnotatedBlock(
      'table',
      node as MarkdownPreviewPositionNode,
      <table {...props}>{children}</table>
    )
  },
  li: function MarkdownPreviewListItem({ node, children, ...props }) {
    const {
      activeAnnotationBlockKey,
      getMarkdownCommentsForRange,
      handleAnnotatedMarkdownBlockClick,
      renderAnnotationControls
    } = useMarkdownPreviewAnnotations()
    const positionNode = node as MarkdownPreviewPositionNode
    const range = hasMarkdownPreviewNestedBlock(positionNode)
      ? null
      : getMarkdownPreviewBlockRange(positionNode)
    if (!range) {
      return <li {...props}>{children}</li>
    }
    const blockKey = `li:${range.startLine}-${range.endLine}`
    const controls = renderAnnotationControls(
      range,
      blockKey,
      getMarkdownPreviewAnnotationQuote(children)
    )
    if (!controls) {
      // Why: the list wrapper reserves the review-note grid column, so skip it like wrapAnnotatedBlock.
      return (
        <li {...props} data-source-line={range.startLine} data-source-end-line={range.endLine}>
          {children}
        </li>
      )
    }
    return (
      <li {...props}>
        <div
          className={cn(
            'markdown-annotation-list-block',
            getMarkdownCommentsForRange(range).length > 0 && 'has-review-notes',
            activeAnnotationBlockKey === blockKey && 'is-adding-note'
          )}
          data-source-line={range.startLine}
          data-source-end-line={range.endLine}
          data-annotation-block-key={blockKey}
          onClick={(event) => handleAnnotatedMarkdownBlockClick(range, event)}
        >
          <span className="markdown-annotation-list-content">{children}</span>
          {controls}
        </div>
      </li>
    )
  },
  h1: annotatedHeading('h1'),
  h2: annotatedHeading('h2'),
  h3: annotatedHeading('h3'),
  h4: annotatedHeading('h4'),
  h5: annotatedHeading('h5'),
  h6: annotatedHeading('h6')
} satisfies Components

export function useMarkdownPreviewComponents({
  foundation,
  viewport,
  filePath,
  onOpenDocument,
  disableImages,
  linkClickOverride
}: {
  foundation: MarkdownPreviewFoundation
  viewport: Pick<MarkdownPreviewViewport, 'scrollToAnchor'>
  filePath: string
  disableImages: boolean
  linkClickOverride?: MarkdownPreviewProps['linkClickOverride']
  onOpenDocument?: (
    document: MarkdownDocument,
    options?: { anchor?: string | null }
  ) => void | Promise<void>
}): { components: Components; previewImageContext: MarkdownPreviewImageContextValue } {
  const {
    markdownDocumentIndex,
    activateMarkdownLink,
    isMac,
    imageRuntimeContext,
    sourceRoutingWorktreeId,
    worktreeRoot,
    resolvedSourceRuntimeEnvironmentId,
    sourceOwner,
    worktreesByRepo,
    sourceWorktree,
    openFile,
    openMarkdownPreview,
    setMarkdownViewMode
  } = foundation
  const t = useTranslate()
  const { scrollToAnchor } = viewport
  const expandMermaidDiagram = useMermaidDiagramExpand()
  // Why: saving a review note rewrites the worktree rows. Links read them at click time so that
  // write cannot rebuild components and remount images and Mermaid diagrams.
  const readWorktreeRouting = useLatestHandler(() => ({ worktreesByRepo, sourceWorktree }))

  const onModifierClick = useLatestHandler(
    (event: React.MouseEvent<HTMLImageElement>, src?: string) => {
      if (
        !isMarkdownPreviewOpenModifier(event, isMac) ||
        !src ||
        !sourceRoutingWorktreeId ||
        !worktreeRoot
      ) {
        return false
      }
      event.preventDefault()
      event.stopPropagation()
      void activateMarkdownLink(src, {
        sourceFilePath: filePath,
        worktreeId: sourceRoutingWorktreeId,
        worktreeRoot,
        runtimeEnvironmentId: resolvedSourceRuntimeEnvironmentId,
        sourceOwner
      })
      return true
    }
  )
  const previewImageContext = useMemo<MarkdownPreviewImageContextValue>(
    () => ({
      disableImages,
      imageContext: { filePath, runtimeContext: imageRuntimeContext },
      onModifierClick
    }),
    [disableImages, filePath, imageRuntimeContext, onModifierClick]
  )

  const components = useMemo<Components>(() => {
    const linkContext = {
      isMac,
      sourceOwner,
      sourceRoutingWorktreeId,
      resolvedSourceRuntimeEnvironmentId,
      worktreeRoot,
      activateMarkdownLink,
      openFile,
      openMarkdownPreview,
      setMarkdownViewMode,
      scrollToAnchor
    }
    const linkAction = (event: React.MouseEvent, href: string | undefined) => ({
      event,
      href,
      filePath,
      context: { ...linkContext, ...readWorktreeRouting() }
    })
    const activateLink = (
      event: React.MouseEvent<HTMLElement>,
      href: string | undefined,
      auxiliary = false
    ): void => {
      if (linkClickOverride !== undefined) {
        if (!auxiliary && href?.startsWith('#') && routeNativeChatHref(href).kind === 'none') {
          void handleMarkdownPreviewLinkClick(linkAction(event, href))
        } else if (!auxiliary || event.button === 1) {
          event.stopPropagation()
          linkClickOverride?.(event, href)
          event.preventDefault()
        }
      } else if (auxiliary) {
        handleMarkdownPreviewLinkAuxClick(linkAction(event, href))
      } else {
        void handleMarkdownPreviewLinkClick(linkAction(event, href))
      }
    }
    const guardMermaidMiddleButton = (event: React.MouseEvent): void => {
      if (
        event.button === 1 &&
        isMarkdownPreviewExternalHttpHref(mermaidLinkHref(event), filePath)
      ) {
        preventMiddleButtonDefault(event)
      }
    }

    return {
      ...annotatedBlockComponents,
      ...(disableImages ? { img: ({ alt }) => <>{alt}</> } : {}),
      a: ({ href, children, className, ...props }) => {
        const docLinkTarget = parseMarkdownDocLinkHref(href)
        if (docLinkTarget !== null) {
          const resolution = resolveMarkdownDocLink(docLinkTarget, markdownDocumentIndex)
          const title =
            resolution.status === 'ambiguous'
              ? t(
                  'auto.components.editor.MarkdownPreview.docLinkAmbiguous',
                  'Document link is ambiguous'
                )
              : t('auto.components.editor.MarkdownPreview.docLinkNotFound', 'Document not found')

          const handleDocLinkClick = (event: React.MouseEvent<HTMLAnchorElement>): void => {
            event.preventDefault()
            if (resolution.status === 'resolved' && onOpenDocument) {
              void onOpenDocument(resolution.document, {
                anchor: getMarkdownDocLinkAnchor(resolution.heading)
              })
            }
          }

          return (
            <a
              {...props}
              href={href}
              className={`${className ?? ''} ${
                resolution.status === 'resolved' ? 'markdown-doc-link' : 'markdown-doc-link-broken'
              }`.trim()}
              title={resolution.status === 'resolved' ? undefined : title}
              onClick={handleDocLinkClick}
            >
              {children}
            </a>
          )
        }

        const isMiddleClickable = isMarkdownPreviewExternalHttpHref(href, filePath)

        return (
          <a
            {...props}
            href={href}
            className={className}
            onMouseDown={isMiddleClickable ? preventMiddleButtonDefault : undefined}
            onMouseUp={isMiddleClickable ? preventMiddleButtonDefault : undefined}
            onAuxClick={isMiddleClickable ? (event) => activateLink(event, href, true) : undefined}
            onClick={(event) => activateLink(event, href)}
            style={{ cursor: 'pointer' }}
          >
            {children}
          </a>
        )
      },
      code: ({ className, children, ...props }) => {
        if (hasMermaidCodeClass(className)) {
          return (
            <div
              onClickCapture={(event) => {
                const href = mermaidLinkHref(event)
                if (href) {
                  // Handle the SVG link before the diagram's click-to-expand handler.
                  event.stopPropagation()
                  activateLink(event, href)
                }
              }}
              onMouseDown={guardMermaidMiddleButton}
              onMouseUp={guardMermaidMiddleButton}
              onAuxClick={(event) => activateLink(event, mermaidLinkHref(event), true)}
            >
              <MermaidBlock content={String(children).trimEnd()} onExpand={expandMermaidDiagram} />
            </div>
          )
        }
        return (
          <code className={className} {...props}>
            {children}
          </code>
        )
      }
    }
  }, [
    filePath,
    disableImages,
    activateMarkdownLink,
    expandMermaidDiagram,
    isMac,
    linkClickOverride,
    markdownDocumentIndex,
    onOpenDocument,
    openFile,
    openMarkdownPreview,
    readWorktreeRouting,
    scrollToAnchor,
    setMarkdownViewMode,
    sourceOwner,
    resolvedSourceRuntimeEnvironmentId,
    sourceRoutingWorktreeId,
    t,
    worktreeRoot
  ])

  return { components, previewImageContext }
}
