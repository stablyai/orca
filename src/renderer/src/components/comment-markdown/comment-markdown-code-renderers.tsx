import React, { createContext, useContext } from 'react'
import type { Element } from 'hast'
import { isMermaidFence, isMermaidPre, renderMermaidFence } from './comment-mermaid-fence'
import type { DocumentCodeBlockRenderer } from './comment-markdown-element-renderers'
import {
  CommentMarkdownClosingFenceContext,
  MARKDOWN_CLOSING_FENCE
} from './comment-markdown-code-fence'
import { commentMarkdownUrlTransform, isTrustedCompactImageSrc } from './comment-markdown-sanitize'
import {
  isMarkdownCarouselLanguage,
  parseMarkdownImageCarousel,
  type MarkdownCarouselImage
} from '../../../../shared/markdown/markdown-carousel'
import { MarkdownImageCarousel } from '@/components/editor/document-images/MarkdownImageCarousel'
import { getMarkdownPreviewTreeText } from '@/components/editor/markdown-preview/render-tree/markdown-preview-tree-content'

import {
  CommentMarkdownMermaidContext,
  CommentMarkdownMermaidSourceContext
} from './comment-markdown-mermaid-policy'

export type CommentMarkdownCarouselImageRenderer = (image: MarkdownCarouselImage) => React.ReactNode
export const CommentMarkdownCarouselImageContext = createContext<
  CommentMarkdownCarouselImageRenderer | false | null
>(null)

const IMG_TRANSFORM_NODE: Element = {
  type: 'element',
  tagName: 'img',
  properties: {},
  children: []
}

// overflow-x-auto alone computes overflow-y to auto; the Expand button overhanging a short, wide
// diagram then makes this a vertical scroller that traps chat wheel scrolls.
const diagramClassName =
  'my-3 min-w-0 max-w-full overflow-x-auto overflow-y-hidden rounded-md border border-border/60 p-3 [&_.mermaid-block]:min-w-0 [&_.mermaid-block_pre]:my-0 [&_.mermaid-block_pre]:max-h-80 [&_.mermaid-block_pre]:max-w-full [&_.mermaid-block_pre]:overflow-x-auto [&_.mermaid-block_pre]:rounded-md [&_.mermaid-block_pre]:bg-accent [&_.mermaid-block_pre]:p-3 [&_.mermaid-block_pre]:font-mono [&_.mermaid-block_pre]:text-[12px]'

/** Top-level block nodes use local lines; retain their whole-document start offset. */
export const CommentMarkdownBlockLineContext = createContext(1)

/** The Markdown the current block was parsed from; node offsets index into it. */
export const CommentMarkdownBlockSourceContext = createContext<string | null>(null)

export function CommentMarkdownDocumentCode({
  className,
  children
}: {
  className?: string
  children?: React.ReactNode
}): React.JSX.Element {
  const renderMermaid = useContext(CommentMarkdownMermaidContext)
  const renderDrawnSource = useContext(CommentMarkdownMermaidSourceContext)
  if (renderMermaid && !renderDrawnSource && isMermaidFence(className)) {
    return renderMermaidFence(children, diagramClassName)
  }
  return (
    <code
      dir="ltr"
      className="rounded bg-accent px-1.5 py-0.5 font-mono text-[0.92em] [overflow-wrap:anywhere]"
    >
      {children}
    </code>
  )
}

export function CommentMarkdownDocumentPre({
  children,
  renderCodeBlock,
  renderDefaultCarouselImage,
  node
}: {
  children?: React.ReactNode
  renderCodeBlock?: DocumentCodeBlockRenderer
  renderDefaultCarouselImage?: CommentMarkdownCarouselImageRenderer
  node?: Element
}): React.JSX.Element {
  const renderMermaid = useContext(CommentMarkdownMermaidContext)
  const renderDrawnSource = useContext(CommentMarkdownMermaidSourceContext)
  const blockStartLine = useContext(CommentMarkdownBlockLineContext)
  const isConfirmed = useContext(CommentMarkdownClosingFenceContext)
  const customCarouselImage = useContext(CommentMarkdownCarouselImageContext)
  if (renderMermaid && !renderDrawnSource && isMermaidPre(children)) {
    return <>{children}</>
  }
  const child = React.Children.toArray(children)[0]
  const language = React.isValidElement<{ className?: string; children?: React.ReactNode }>(child)
    ? child.props.className?.match(/(?:^|\s)language-([^\s]+)/)?.[1]
    : undefined
  const blockLine = node?.position?.start.line
  const parsedCode = node?.children[0]
  if (renderMermaid && isMarkdownCarouselLanguage(language)) {
    const rawSource =
      parsedCode?.type === 'element'
        ? getMarkdownPreviewTreeText(parsedCode, false)
        : React.isValidElement<{ children?: React.ReactNode }>(child)
          ? String(child.props.children ?? '')
          : ''
    const images = parseMarkdownImageCarousel(rawSource)
    const renderCarouselImage =
      customCarouselImage === false
        ? null
        : (customCarouselImage ??
          (renderDefaultCarouselImage &&
          images?.every(
            (image) =>
              (/^https?:\/\//i.test(image.src) || isTrustedCompactImageSrc(image.src)) &&
              Boolean(commentMarkdownUrlTransform(image.src, 'src', IMG_TRANSFORM_NODE))
          )
            ? renderDefaultCarouselImage
            : null))
    if (images && renderCarouselImage) {
      return <MarkdownImageCarousel images={images} renderImage={renderCarouselImage} />
    }
  }
  const fenceClosed =
    isConfirmed !== null &&
    parsedCode?.type === 'element' &&
    parsedCode.properties[MARKDOWN_CLOSING_FENCE] === 'true' &&
    isConfirmed(node?.position)
  // Render as a component so its hooks cannot join this early-returning component’s hook order.
  const CodeBlock = renderCodeBlock
  const code = CodeBlock ? (
    <CodeBlock
      language={language}
      sourceLine={blockLine === undefined ? undefined : blockStartLine + blockLine - 1}
      fenceClosed={fenceClosed}
    >
      {children}
    </CodeBlock>
  ) : (
    <pre
      dir="ltr"
      className="my-3 max-h-80 max-w-full overflow-x-auto rounded-md bg-accent p-3 font-mono text-[12px]"
    >
      {children}
    </pre>
  )
  return renderDrawnSource &&
    isMermaidPre(children) &&
    React.isValidElement<{ children?: React.ReactNode }>(child)
    ? renderMermaidFence(
        child.props.children,
        diagramClassName,
        code,
        renderMermaid,
        renderDrawnSource(String(child.props.children), code)
      )
    : code
}
