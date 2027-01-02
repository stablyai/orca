import React, { useContext, useMemo } from 'react'
import type { Element as HastElement } from 'hast'
import { visitParents } from 'unist-util-visit-parents'
import type { Components } from 'react-markdown'
import type { MarkdownDocument } from '../../../../../../shared/file-listing/file-document'
import CodeBlockCopyButton from './CodeBlockCopyButton'
import { MarkdownPreviewDetails } from './MarkdownPreviewDetails'
import {
  MarkdownPreviewImage,
  MarkdownPreviewImageContext,
  type MarkdownPreviewImageContextValue
} from './MarkdownPreviewImage'
import MermaidBlock from '../../diagrams/MermaidBlock'
import { useMermaidDiagramExpand } from '../../diagrams/use-mermaid-diagram-expand'
import {
  getMarkdownDocLinkAnchor,
  getMarkdownDocumentIndex,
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
import type { MarkdownPreviewPositionNode } from './markdown-preview-types'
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
import { MarkdownPreviewTable } from './MarkdownPreviewTable'

// A fresh listing updates wiki links without reparsing the entire Markdown body.
export const MarkdownPreviewDocIndexContext = React.createContext(getMarkdownDocumentIndex([]))

function hasMermaidCodeClass(value: unknown): boolean {
  return (
    typeof value === 'string' &&
    (/language-mermaid/.test(value) || /^language-mermaid(?:\s|$)/i.test(value))
  )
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

// HTML can drop the first newline of a pre or render a br as an extra one.
// Trust only rendered lines whose visible text points to one source line.
function rawPreLines(pre: HastElement): string {
  const lines: number[] = []
  let row = 0
  visitParents(pre, 'text', ({ value, position }) => {
    const parts = value.split(/\r\n?|\n/)
    const known = position && position.end.line - position.start.line === parts.length - 1
    parts.forEach((part, index) => {
      if (part) {
        const line = known ? position.start.line + index : 0
        lines[row] = (lines[row] ?? line) === line ? line : 0
      }
      if (index < parts.length - 1) {
        row++
      }
    })
  })
  return lines.join(',')
}

// Why: review-note state reaches blocks through context; new component types would remount the
// whole document and reset its scroll position.
const annotatedBlockComponents = {
  details: MarkdownPreviewDetails,
  pre: function MarkdownPreviewPre({ node, children, ...props }) {
    const { wrapAnnotatedBlock } = useMarkdownPreviewAnnotations()
    const { imageContext, onModifierClick } = useContext(MarkdownPreviewImageContext)
    const code = node?.children.find((c) => c.type === 'element' && c.tagName === 'code')
    const classes =
      code?.type === 'element' && Array.isArray(code.properties.className)
        ? code.properties.className
        : []
    const images =
      code && classes.some(hasMarkdownCarouselCodeClass)
        ? parseMarkdownImageCarousel(getMarkdownPreviewTreeText(code))
        : null
    // Markdown code blocks give pre and code one source start; raw HTML tags keep their own.
    const codeStart = code?.position?.start.offset
    const hasRenderedNewline = codeStart !== undefined && codeStart === node?.position?.start.offset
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
        <CodeBlockCopyButton
          {...props}
          wrapInPre={!hasMermaidCodeClass(classes.join(' '))}
          hasRenderedNewline={hasRenderedNewline}
          data-code-offset={hasRenderedNewline ? codeStart : undefined}
          data-raw-pre-lines={node && !hasRenderedNewline ? rawPreLines(node) : undefined}
        >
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
  table: function MarkdownPreviewAnnotatedTable({ node, children, ...props }) {
    const { wrapAnnotatedBlock } = useMarkdownPreviewAnnotations()
    return wrapAnnotatedBlock(
      'table',
      node as MarkdownPreviewPositionNode,
      <MarkdownPreviewTable node={node} {...props}>
        {children}
      </MarkdownPreviewTable>
    )
  },
  // Table dividers and nested lists are absent from the visible text. Keep their own positions
  // separate from review block anchors, which also drive scrolling and annotation navigation.
  tr: ({ node, ...props }) => <tr {...props} data-copy-line={node?.position?.start.line} />,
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
      return (
        <li {...props} data-copy-line={node?.position?.start.line}>
          {children}
        </li>
      )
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
  scrollCacheKey,
  onOpenDocument
}: {
  foundation: MarkdownPreviewFoundation
  viewport: Pick<MarkdownPreviewViewport, 'scrollToAnchor'>
  filePath: string
  scrollCacheKey: string
  onOpenDocument?: (
    document: MarkdownDocument,
    options?: { anchor?: string | null }
  ) => void | Promise<void>
}): { components: Components; previewImageContext: MarkdownPreviewImageContextValue } {
  const {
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
  // A reload replaces the opener; a new component type would remount images and Mermaid diagrams.
  const openDocument = useLatestHandler(
    (document: MarkdownDocument, options?: { anchor?: string | null }) =>
      onOpenDocument?.(document, options)
  )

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
      imageContext: { filePath, runtimeContext: imageRuntimeContext },
      scrollCacheKey,
      onModifierClick
    }),
    [filePath, imageRuntimeContext, scrollCacheKey, onModifierClick]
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
      a: function MarkdownPreviewAnchor({ href, children, className, ...props }) {
        const docLinkTarget = parseMarkdownDocLinkHref(href)
        if (docLinkTarget !== null) {
          const index = React.use(MarkdownPreviewDocIndexContext)
          const resolution = resolveMarkdownDocLink(docLinkTarget, index)
          const title =
            resolution.status === 'ambiguous'
              ? t(
                  'auto.components.editor.MarkdownPreview.docLinkAmbiguous',
                  'Document link is ambiguous'
                )
              : t('auto.components.editor.MarkdownPreview.docLinkNotFound', 'Document not found')

          const handleDocLinkClick = (event: React.MouseEvent<HTMLAnchorElement>): void => {
            event.preventDefault()
            if (resolution.status === 'resolved') {
              void openDocument(resolution.document, {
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
            onAuxClick={
              isMiddleClickable
                ? (event) => handleMarkdownPreviewLinkAuxClick(linkAction(event, href))
                : undefined
            }
            onClick={(event) => void handleMarkdownPreviewLinkClick(linkAction(event, href))}
            style={{ cursor: 'pointer' }}
          >
            {children}
          </a>
        )
      },
      code: ({ node, className, children, ...props }) => {
        if (hasMermaidCodeClass(className)) {
          return (
            <div
              onClickCapture={(event) => {
                const href = mermaidLinkHref(event)
                if (href) {
                  // Handle the SVG link before the diagram's click-to-expand handler.
                  event.stopPropagation()
                  void handleMarkdownPreviewLinkClick(linkAction(event, href))
                }
              }}
              onMouseDown={guardMermaidMiddleButton}
              onMouseUp={guardMermaidMiddleButton}
              onAuxClick={(event) =>
                handleMarkdownPreviewLinkAuxClick(linkAction(event, mermaidLinkHref(event)))
              }
            >
              <MermaidBlock content={String(children).trimEnd()} onExpand={expandMermaidDiagram} />
            </div>
          )
        }
        const position = node?.position
        const multiline = position && position.start.line !== position.end.line ? position : null
        return (
          <code
            className={className}
            {...props}
            data-code-from={multiline?.start.offset}
            data-code-to={multiline?.end.offset}
            data-code-last-line={multiline?.end.line}
          >
            {children}
          </code>
        )
      }
    }
  }, [
    filePath,
    activateMarkdownLink,
    expandMermaidDiagram,
    isMac,
    openDocument,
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
