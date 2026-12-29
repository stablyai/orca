import type { Root } from 'mdast'
import { visit } from 'unist-util-visit'
import CommentMarkdown, {
  type CommentMarkdownExtension
} from '@/components/comment-markdown/CommentMarkdown'
import { AttachmentFallbackLink } from '@/components/comment-markdown/comment-markdown-github-attachment-media'
import { createDocumentCommentMarkdownComponents } from '@/components/comment-markdown/comment-markdown-element-renderers'
import { useTranslate } from '@/i18n/use-translate'

// The bot reads HTML comments, so its owner must see them too.
function remarkShowHtmlComments() {
  return (tree: Root): void =>
    visit(tree, 'html', (node, _index, parent) => {
      const tag = parent?.type === 'root' || parent?.type === 'listItem' ? 'div' : 'span'
      node.value = node.value.replace(
        /<!--[\s\S]*?(?:-->|$)/g,
        (comment) =>
          `<${tag} class="whitespace-pre-wrap">${comment.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</${tag}>`
      )
    })
}

// Reading a SOUL.md must not fetch remote media, so pictures and videos stay links.
const SOUL_MARKDOWN: CommentMarkdownExtension = {
  remarkPlugins: [remarkShowHtmlComments],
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
      // As in chat: a tag such as `<rules>` and a path such as `src/__tests__/` are shown as written.
      htmlAsText="unpaired"
      singleTildeStrikethrough={false}
      // Diagrams and carousels can fetch pictures as well.
      renderMermaid={false}
      extension={SOUL_MARKDOWN}
      className="text-[13px] leading-[20px] text-foreground/90 [&_h1]:text-[16px] [&_h1]:font-semibold [&_h1]:tracking-tight [&_h2]:text-2xs [&_h2]:font-semibold [&_h2]:tracking-wider [&_h2]:text-muted-foreground [&_h2]:uppercase [&_h3]:text-[13px] [&_h3]:font-semibold"
    />
  )
}
