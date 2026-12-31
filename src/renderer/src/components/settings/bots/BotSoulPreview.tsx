import type { Definition, FootnoteDefinition, Nodes, Root } from 'mdast'
import { SKIP, visit } from 'unist-util-visit'
import type { VFile } from 'vfile'
import CommentMarkdown, {
  type CommentMarkdownExtension
} from '@/components/comment-markdown/CommentMarkdown'
import { AttachmentFallbackLink } from '@/components/comment-markdown/comment-markdown-github-attachment-media'
import { createDocumentCommentMarkdownComponents } from '@/components/comment-markdown/comment-markdown-element-renderers'
import { useTranslate } from '@/i18n/use-translate'
import { remarkGfmTagFilter } from '#shared/markdown/remark-gfm-tag-filter'

// Markdown drops definitions that nothing shown refers to, but the bot reads them.
function remarkUnusedDefinitionsAsWritten() {
  return (tree: Root, file: VFile): void => {
    const links = new Map<string, Definition>()
    const footnotes = new Map<string, FootnoteDefinition>()
    visit(tree, (node) => {
      // Of two definitions with one name, Markdown uses the first.
      if (node.type === 'definition' && !links.has(node.identifier)) {
        links.set(node.identifier, node)
      } else if (node.type === 'footnoteDefinition' && !footnotes.has(node.identifier)) {
        footnotes.set(node.identifier, node)
      }
    })
    if (links.size + footnotes.size === 0) {
      return
    }
    const used = new Set<Nodes>()
    const followReferences = (from: Root | FootnoteDefinition): void =>
      visit(from, (node) => {
        if (node.type === 'footnoteDefinition' && node !== from) {
          return SKIP
        }
        if (node.type === 'linkReference' || node.type === 'imageReference') {
          const link = links.get(node.identifier)
          if (link) {
            used.add(link)
          }
        } else if (node.type === 'footnoteReference') {
          const footnote = footnotes.get(node.identifier)
          if (footnote && !used.has(footnote)) {
            used.add(footnote)
            followReferences(footnote)
          }
        }
        return undefined
      })
    followReferences(tree)
    // Positions do not count a byte order mark.
    const source = String(file).replace(/^\uFEFF/, '')
    visit(tree, (parent) => {
      if (
        parent.type === 'root' ||
        parent.type === 'listItem' ||
        parent.type === 'blockquote' ||
        parent.type === 'footnoteDefinition'
      ) {
        parent.children.forEach((node, index) => {
          if (
            (node.type === 'definition' || node.type === 'footnoteDefinition') &&
            !used.has(node)
          ) {
            const value = source.slice(node.position?.start.offset, node.position?.end.offset)
            // A definition inside it can still serve text elsewhere.
            visit(node, (nested) => {
              if (used.has(nested) && nested.type === 'definition') {
                tree.children.push(nested)
              }
            })
            parent.children[index] = { type: 'html', value }
          }
        })
      }
    })
  }
}

// The bot reads tags and comments, so its owner must see them as written.
function remarkHtmlAsWritten() {
  return (tree: Root): void =>
    visit(tree, 'html', (node, _index, parent) => {
      const isBlock =
        parent?.type === 'root' ||
        parent?.type === 'listItem' ||
        parent?.type === 'blockquote' ||
        parent?.type === 'footnoteDefinition'
      const escaped = node.value.replace(/&/g, '&amp;').replace(/</g, '&lt;')
      const text = `<span class="whitespace-pre-wrap">${escaped}</span>`
      node.value = isBlock ? `<p>${text}</p>` : text
    })
}

// Markdown drops cells beyond the header's, such as after an unescaped pipe in code.
function remarkSurplusTableCells() {
  return (tree: Root): void =>
    visit(tree, 'table', (table) => {
      const columns = table.children[0].children.length
      for (const row of table.children) {
        const surplus = row.children.splice(columns)
        for (const cell of surplus) {
          row.children[columns - 1].children.push({ type: 'text', value: ' | ' }, ...cell.children)
        }
      }
    })
}

// Reading a SOUL.md must not fetch remote media, so pictures and videos stay links.
const SOUL_MARKDOWN: CommentMarkdownExtension = {
  // The tag filter would escape `<script>` a second time.
  remarkPlugins: [
    [remarkGfmTagFilter, false],
    remarkUnusedDefinitionsAsWritten,
    remarkSurplusTableCells,
    remarkHtmlAsWritten
  ],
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
      className="text-[13px] leading-[20px] text-foreground/90 [&_code]:bg-foreground/[0.08] [&_pre]:bg-foreground/[0.08] [&>hr:first-child]:mt-0 [&_h1]:text-[16px] [&_h1]:text-foreground [&_h3]:text-foreground [&_h1]:font-semibold [&_h1]:tracking-tight [&_h2]:text-2xs [&_h2]:font-semibold [&_h2]:tracking-wider [&_h2]:text-muted-foreground [&_h2]:uppercase [&_h3]:text-[13px] [&_h3]:font-semibold"
    />
  )
}
