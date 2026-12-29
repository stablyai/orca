import type { Root } from 'mdast'
import { visit } from 'unist-util-visit'
import CommentMarkdown, {
  type CommentMarkdownExtension
} from '@/components/comment-markdown/CommentMarkdown'
import { AttachmentFallbackLink } from '@/components/comment-markdown/comment-markdown-github-attachment-media'
import { createDocumentCommentMarkdownComponents } from '@/components/comment-markdown/comment-markdown-element-renderers'
import { useTranslate } from '@/i18n/use-translate'
import { remarkGfmTagFilter } from '#shared/markdown/remark-gfm-tag-filter'

// The bot reads tags and comments, so its owner must see them as written.
function remarkHtmlAsWritten() {
  return (tree: Root): void =>
    visit(tree, 'html', (node, _index, parent) => {
      const isBlock =
        parent?.type === 'root' || parent?.type === 'listItem' || parent?.type === 'blockquote'
      const escaped = node.value.replace(/&/g, '&amp;').replace(/</g, '&lt;')
      const text = `<span class="whitespace-pre-wrap">${escaped}</span>`
      node.value = isBlock ? `<p>${text}</p>` : text
    })
}

// Reading a SOUL.md must not fetch remote media, so pictures and videos stay links.
const SOUL_MARKDOWN: CommentMarkdownExtension = {
  // The tag filter would escape `<script>` a second time.
  remarkPlugins: [[remarkGfmTagFilter, false], remarkHtmlAsWritten],
  extraFlowSyntaxMarkers: [],
  sanitizeAttributes: {},
  components: {
    a: createDocumentCommentMarkdownComponents(undefined, undefined, false).a,
    img: ({ src, alt }) =>
      src ? <AttachmentFallbackLink href={src}>{alt || src}</AttachmentFallbackLink> : alt
  }
}

/** A bot's SOUL.md as its owner reads it in Settings, with quiet section headings. */
export function BotSoulPreview({ content }: { content: string }): React.JSX.Element {
  const t = useTranslate()
  if (!content.trim()) {
    return (
      <p className="text-xs text-muted-foreground">
        {t('settings.bots.soulEmpty', 'No instructions yet. Double-click or select Edit to write.')}
      </p>
    )
  }
  return (
    <CommentMarkdown
      content={content}
      variant="document"
      // As in chat: a path such as `src/__tests__/` is shown as written.
      singleTildeStrikethrough={false}
      // Diagrams and carousels can fetch pictures as well.
      renderMermaid={false}
      extension={SOUL_MARKDOWN}
      className="text-[13px] leading-[20px] text-foreground/90 [&_h1]:text-[16px] [&_h1]:font-semibold [&_h1]:tracking-tight [&_h2]:text-2xs [&_h2]:font-semibold [&_h2]:tracking-wider [&_h2]:text-muted-foreground [&_h2]:uppercase [&_h3]:text-[13px] [&_h3]:font-semibold"
    />
  )
}
