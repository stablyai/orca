import { GitHubBodyImageUrlsContext } from './comment-markdown-github-image-urls'
import React from 'react'
import { isTrustedCompactImageSrc } from './comment-markdown-sanitize'
import type { Components } from 'react-markdown'
import { NATIVE_CHAT_FILE_HREF_PREFIX } from '../../../../shared/native-chat/file-access/native-chat-href-routing'
import {
  CommentMarkdownDocumentCode,
  CommentMarkdownDocumentPre
} from './comment-markdown-code-renderers'
import {
  GitHubUserAttachmentImage,
  GitHubUserAttachmentVideo,
  isGitHubUserAttachmentUrl,
  isGitHubUserAttachmentVideoLink
} from './comment-markdown-github-attachment-media'
import { ExpandableMarkdownImage } from './MarkdownImageLightbox'
import { MarkdownGitHubCallout } from '@/components/comment-markdown/markdown-github-callout'
import { readGitHubCalloutKind } from '../../../../shared/github/markdown/github-callouts'
import {
  MARKDOWN_TABLE_CELL_COMPONENTS,
  MarkdownList,
  MarkdownListItem,
  markdownNodeDirection
} from './markdown-text-direction'

function compactHeading(level: 1 | 2 | 3 | 4 | 5 | 6, className: string): Components['h1'] {
  return ({ node, children }) => (
    <span dir={markdownNodeDirection(node)} className={className} role="heading" aria-level={level}>
      {children}
    </span>
  )
}

function documentHeading(
  Tag: 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6',
  className: string
): Components['h1'] {
  return ({ node, children }) => (
    <Tag dir={markdownNodeDirection(node)} className={className}>
      {children}
    </Tag>
  )
}

const COMPACT_HEADING_COMPONENTS: Pick<Components, 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6'> = {
  h1: compactHeading(1, 'comment-md-h comment-md-h1 font-bold'),
  h2: compactHeading(2, 'comment-md-h comment-md-h2 font-bold'),
  h3: compactHeading(3, 'comment-md-h comment-md-h3 font-semibold'),
  h4: compactHeading(4, 'comment-md-h font-semibold'),
  h5: compactHeading(5, 'comment-md-h font-semibold'),
  h6: compactHeading(6, 'comment-md-h font-semibold')
}

const DOCUMENT_HEADING_COMPONENTS: Pick<Components, 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6'> = {
  h1: documentHeading('h1', 'mb-2 mt-4 text-[18px] font-semibold leading-tight first:mt-0'),
  h2: documentHeading('h2', 'mb-2 mt-4 text-[16px] font-semibold leading-tight first:mt-0'),
  h3: documentHeading('h3', 'mb-2 mt-3 text-[15px] font-semibold leading-tight first:mt-0'),
  h4: documentHeading('h4', 'mb-1 mt-3 font-semibold first:mt-0'),
  h5: documentHeading('h5', 'mb-1 mt-3 font-semibold first:mt-0'),
  h6: documentHeading('h6', 'mb-1 mt-3 font-semibold first:mt-0')
}

export type CommentMarkdownLinkClickHandler = (
  event: React.MouseEvent<HTMLElement>,
  href: string | undefined
) => void

/** Rendered as a component, so it may hold state. */
export type DocumentCodeBlockRenderer = (props: {
  children?: React.ReactNode
  language?: string
  /** Whole-document fence line stays stable while streaming only escapes within lines or appends text. */
  sourceLine?: number
  fenceClosed?: boolean
}) => React.JSX.Element

function handleMarkdownAnchorClick(
  event: React.MouseEvent<HTMLAnchorElement>,
  href: string | undefined,
  onLinkClick: CommentMarkdownLinkClickHandler | undefined
): void {
  // Link clicks must not activate outer cards; images consume clicks only with a wired handler.
  event.stopPropagation()
  const trimmedHref = href?.trim()
  if (
    trimmedHref?.toLowerCase().startsWith('file:') ||
    trimmedHref?.startsWith(NATIVE_CHAT_FILE_HREF_PREFIX)
  ) {
    event.preventDefault()
  }
  onLinkClick?.(event, href)
}

function handleMarkdownAnchorAuxClick(
  event: React.MouseEvent<HTMLAnchorElement>,
  href: string | undefined,
  onLinkClick: CommentMarkdownLinkClickHandler | undefined
): void {
  if (event.button === 1) {
    handleMarkdownAnchorClick(event, href, onLinkClick)
  }
}

function handleMarkdownImageClick(
  event: React.MouseEvent<HTMLImageElement>,
  src: string | undefined,
  onLinkClick: CommentMarkdownLinkClickHandler | undefined
): void {
  if (!onLinkClick) {
    return
  }
  event.stopPropagation()
  onLinkClick(event, src)
}

export function createCompactCommentMarkdownComponents(
  onLinkClick?: CommentMarkdownLinkClickHandler,
  expandImages = false
): Components {
  return {
    // Avoid paragraph margins in dense cards.
    p: ({ node, children }) => (
      <span dir={markdownNodeDirection(node)} className="comment-md-p">
        {children}
      </span>
    ),
    a: ({ node, href, children }) => (
      <a
        dir={markdownNodeDirection(node)}
        href={href || undefined}
        target="_blank"
        rel="noreferrer"
        className="underline underline-offset-2 text-foreground/80 hover:text-foreground"
        onClick={(e) => handleMarkdownAnchorClick(e, href, onLinkClick)}
        onAuxClick={(e) => handleMarkdownAnchorAuxClick(e, href, onLinkClick)}
      >
        {children}
      </a>
    ),
    // Bare fences have no language class; style all code inline, then use higher-specificity pre/code overrides for blocks.
    // Keep compact diagrams as bounded source so async SVG cannot reshape sidebar lists.
    code: ({ children }) => (
      <code
        dir="ltr"
        className="rounded bg-accent px-1 py-px text-[10px] font-mono [overflow-wrap:anywhere]"
      >
        {children}
      </code>
    ),
    pre: ({ children }) => (
      <pre
        dir="ltr"
        className="my-1 max-h-32 max-w-full overflow-x-auto rounded bg-accent p-1.5 text-[10px] font-mono"
      >
        {children}
      </pre>
    ),
    ul: ({ node, children }) => (
      <MarkdownList tag="ul" node={node} className="my-0.5 ms-3 list-disc space-y-0">
        {children}
      </MarkdownList>
    ),
    ol: ({ node, children, start }) => (
      <MarkdownList
        tag="ol"
        node={node}
        start={start}
        className="my-0.5 ms-3 list-decimal space-y-0"
      >
        {children}
      </MarkdownList>
    ),
    // Task checkboxes are read-only; pointer input would otherwise activate card editing.
    li: ({ node, children }) => (
      <MarkdownListItem node={node} className="leading-normal [&>input]:pointer-events-none">
        {children}
      </MarkdownListItem>
    ),
    // Preserve compact span flow while heading roles retain navigable hierarchy.
    ...COMPACT_HEADING_COMPONENTS,
    hr: () => <hr className="my-1 border-border/50" />,
    blockquote: ({ node, children }) => {
      const calloutKind = readGitHubCalloutKind(node?.properties.dataCallout)
      const dir = markdownNodeDirection(node)
      return calloutKind ? (
        <MarkdownGitHubCallout dir={dir} kind={calloutKind} className="my-0.5 border-s-2 ps-2">
          {children}
        </MarkdownGitHubCallout>
      ) : (
        <blockquote
          dir={dir}
          className="my-0.5 border-s-2 border-border/60 ps-2 text-muted-foreground/80"
        >
          {children}
        </blockquote>
      )
    },
    // Inline only app-managed screenshots; avoid fetching arbitrary remote images in compact cards.
    img: ({ alt, src }) => {
      if (!isTrustedCompactImageSrc(src)) {
        if (!src) {
          return alt ? <span>{alt}</span> : null
        }
        return (
          <a
            href={src || undefined}
            target="_blank"
            rel="noreferrer"
            className="underline underline-offset-2 text-foreground/80 hover:text-foreground"
            onClick={(e) => handleMarkdownAnchorClick(e, src, onLinkClick)}
            onAuxClick={(e) => handleMarkdownAnchorAuxClick(e, src, onLinkClick)}
          >
            {alt || src}
          </a>
        )
      }

      if (expandImages) {
        return (
          <ExpandableMarkdownImage
            src={src}
            alt={alt}
            triggerClassName="my-1"
            className="max-h-32 max-w-full rounded-sm object-contain outline outline-1 outline-border/70"
          />
        )
      }

      const image = (
        <img
          src={src}
          alt={alt ?? ''}
          className="my-1 max-h-32 max-w-full rounded-sm object-contain outline outline-1 outline-border/70"
        />
      )
      return src ? (
        <a
          href={src || undefined}
          target="_blank"
          rel="noreferrer"
          onClick={(e) => handleMarkdownAnchorClick(e, src, onLinkClick)}
          onAuxClick={(e) => handleMarkdownAnchorAuxClick(e, src, onLinkClick)}
        >
          {image}
        </a>
      ) : (
        image
      )
    },
    // Contain GFM tables with scrolling so wide content cannot expand narrow sidebar cards.
    table: ({ node, children }) => (
      <div className="my-1 max-w-full overflow-x-auto">
        <table
          dir={markdownNodeDirection(node)}
          className="text-[10px] border-collapse [&_td]:border [&_td]:border-border/40 [&_td]:px-1 [&_td]:py-0.5 [&_th]:border [&_th]:border-border/40 [&_th]:px-1 [&_th]:py-0.5 [&_th]:font-semibold [&_th]:text-start"
        >
          {children}
        </table>
      </div>
    ),
    ...MARKDOWN_TABLE_CELL_COMPONENTS
  } satisfies Components
}

function DocumentMarkdownImage({
  alt,
  src,
  onLinkClick
}: {
  alt?: string
  src?: string
  onLinkClick?: CommentMarkdownLinkClickHandler
}): React.JSX.Element | null {
  const imageUrls = React.useContext(GitHubBodyImageUrlsContext)

  const mapped = Boolean(src && imageUrls?.[src])
  const [attachment, setAttachment] = React.useState({ src, mapped })
  if (attachment.src !== src || (mapped && !attachment.mapped)) {
    setAttachment({ src, mapped })
  }
  // Removing access data must not unmount an already-loaded attachment with the same identity.
  if (
    src &&
    (isGitHubUserAttachmentUrl(src) || mapped || (attachment.src === src && attachment.mapped))
  ) {
    return <GitHubUserAttachmentImage src={src} alt={alt} />
  }
  if (!src) {
    return alt ? <span>{alt}</span> : null
  }
  // Show document screenshots in a viewport lightbox rather than constraining them to the drawer.
  if (onLinkClick) {
    const imageClassName = [
      'my-3 max-h-96 max-w-full rounded-md object-contain',
      'outline outline-1 outline-black/10 dark:outline-white/10',
      'cursor-pointer'
    ].join(' ')
    return (
      <img
        src={src}
        alt={alt ?? ''}
        className={imageClassName}
        onClick={(e) => handleMarkdownImageClick(e, src, onLinkClick)}
      />
    )
  }
  return (
    <ExpandableMarkdownImage
      src={src}
      alt={alt}
      className="max-h-96 max-w-full rounded-md object-contain outline outline-1 outline-black/10 dark:outline-white/10"
    />
  )
}

export function createDocumentCommentMarkdownComponents(
  onLinkClick?: CommentMarkdownLinkClickHandler,
  renderCodeBlock?: DocumentCodeBlockRenderer,
  embedMedia = true
): Components {
  return {
    p: ({ node, children }) => (
      <p dir={markdownNodeDirection(node)} className="my-2 first:mt-0 last:mb-0">
        {children}
      </p>
    ),
    a: ({ node, href, children }) =>
      embedMedia && isGitHubUserAttachmentVideoLink(href, children) ? (
        // GitHub APIs return uploaded videos as links; embed them as GitHub’s renderer does.
        <GitHubUserAttachmentVideo href={href}>{children}</GitHubUserAttachmentVideo>
      ) : (
        <a
          dir={markdownNodeDirection(node)}
          href={href || undefined}
          target="_blank"
          rel="noreferrer"
          className="break-all text-primary underline underline-offset-2 hover:text-primary/80"
          onClick={(e) => handleMarkdownAnchorClick(e, href, onLinkClick)}
          onAuxClick={(e) => handleMarkdownAnchorAuxClick(e, href, onLinkClick)}
        >
          {children}
        </a>
      ),
    code: CommentMarkdownDocumentCode,
    pre: ({ node, children }) => (
      <CommentMarkdownDocumentPre
        renderCodeBlock={renderCodeBlock}
        renderDefaultCarouselImage={(image) => (
          <DocumentMarkdownImage alt={image.alt} src={image.src} onLinkClick={onLinkClick} />
        )}
        node={node}
      >
        {children}
      </CommentMarkdownDocumentPre>
    ),
    ul: ({ node, children }) => (
      <MarkdownList tag="ul" node={node} className="my-2 ms-5 list-disc space-y-1">
        {children}
      </MarkdownList>
    ),
    ol: ({ node, children, start }) => (
      <MarkdownList tag="ol" node={node} start={start} className="my-2 ms-5 list-decimal space-y-1">
        {children}
      </MarkdownList>
    ),
    li: ({ node, children }) => (
      <MarkdownListItem node={node} className="leading-relaxed [&>input]:pointer-events-none">
        {children}
      </MarkdownListItem>
    ),
    ...DOCUMENT_HEADING_COMPONENTS,
    hr: () => <hr className="my-4 border-border/60" />,
    blockquote: ({ node, children }) => {
      const calloutKind = readGitHubCalloutKind(node?.properties.dataCallout)
      const dir = markdownNodeDirection(node)
      return calloutKind ? (
        <MarkdownGitHubCallout dir={dir} kind={calloutKind} className="my-3 border-s-2 ps-3">
          {children}
        </MarkdownGitHubCallout>
      ) : (
        <blockquote
          dir={dir}
          className="my-3 border-s-2 border-border/70 ps-3 text-muted-foreground"
        >
          {children}
        </blockquote>
      )
    },
    img: ({ alt, src }) => <DocumentMarkdownImage alt={alt} src={src} onLinkClick={onLinkClick} />,
    // Contain document GFM tables even in wider dashboard dialogs.
    table: ({ node, children }) => (
      <div className="my-3 max-w-full overflow-x-auto rounded-md border border-border/60">
        <table
          dir={markdownNodeDirection(node)}
          className="min-w-full border-collapse text-[13px] [&_td]:border [&_td]:border-border/50 [&_td]:px-2 [&_td]:py-1.5 [&_th]:border [&_th]:border-border/50 [&_th]:bg-muted/60 [&_th]:px-2 [&_th]:py-1.5 [&_th]:text-start [&_th]:font-semibold"
        >
          {children}
        </table>
      </div>
    ),
    ...MARKDOWN_TABLE_CELL_COMPONENTS
  }
}

export const compactCommentMarkdownComponents: Components = createCompactCommentMarkdownComponents()
export const documentCommentMarkdownComponents: Components =
  createDocumentCommentMarkdownComponents()

export function selectCommentMarkdownComponents({
  variant,
  onLinkClick,
  renderCodeBlock,
  expandImages
}: {
  variant: 'compact' | 'document'
  onLinkClick?: CommentMarkdownLinkClickHandler
  renderCodeBlock?: DocumentCodeBlockRenderer
  expandImages: boolean
}): Components {
  if (variant === 'document') {
    return onLinkClick || renderCodeBlock
      ? createDocumentCommentMarkdownComponents(onLinkClick, renderCodeBlock)
      : documentCommentMarkdownComponents
  }
  return onLinkClick || expandImages
    ? createCompactCommentMarkdownComponents(onLinkClick, expandImages)
    : compactCommentMarkdownComponents
}
