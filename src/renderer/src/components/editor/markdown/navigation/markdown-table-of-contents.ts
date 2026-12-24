import remarkCjkFriendly from 'remark-cjk-friendly/parseOnly'
import remarkFrontmatter from 'remark-frontmatter'
import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { default as MarkdownHeadingSlugger } from 'github-slugger'
import { matchHtmlSuperscriptLinkSource } from '../../rich-markdown/citations/rich-markdown-html-superscript-link-source'
import { MARKDOWN_FRONT_MATTER_FORMATS } from '../source-scanning/markdown-frontmatter'
import { stripInlineMarkdownForToc } from './markdown-toc-text'
import { foldWhitespace } from '../../../../../../shared/text/whitespace-folding'

export { stripInlineMarkdownForToc }

export type MarkdownTocLevel = 1 | 2 | 3 | 4 | 5

export type MarkdownTocItem = {
  children: MarkdownTocItem[]
  id: string
  level: MarkdownTocLevel
  title: string
  /** Heading text as the rich editor shows it: raw HTML tags kept as source, superscript links as their label. Set when it differs from `title`. */
  richEditorTitle?: string
}

export function isMarkdownTocLevel(value: number): value is MarkdownTocLevel {
  return value >= 1 && value <= 5
}

function nearestParent(stack: MarkdownTocItem[], level: MarkdownTocLevel): MarkdownTocItem {
  for (let index = stack.length - 1; index >= 0; index -= 1) {
    const item = stack.at(index)
    if (item && item.level < level) {
      return item
    }
  }
  return stack[0]
}

export function appendTocItem(stack: MarkdownTocItem[], item: MarkdownTocItem): void {
  nearestParent(stack, item.level).children.push(item)
  Reflect.set(stack, item.level, item)
  stack.length = item.level + 1
}

type MarkdownAstNode = {
  alt?: string | null
  children?: MarkdownAstNode[]
  depth?: number
  position?: { start: { offset?: number }; end: { offset?: number } }
  type?: string
  value?: string
}

// Why: mirror the heading text rehype-slug sees: mdast-util-to-string@4.0.0, except inline-code
// line breaks become spaces as mdast-util-to-hast renders them, and raw HTML tags contribute no
// text since rehype-raw turns them into elements. Kept local to avoid the dependency.
// With `richEditorSource`, raw HTML is kept the way the rich editor shows that source instead.
function markdownAstNodeToText(node: MarkdownAstNode, richEditorSource?: string): string {
  if (node.type === 'html' && richEditorSource === undefined) {
    return ''
  }
  if (typeof node.value === 'string') {
    return node.type === 'inlineCode' ? node.value.replace(/\r?\n|\r/g, ' ') : node.value
  }
  if (typeof node.alt === 'string') {
    return node.alt
  }
  const children = node.children ?? []
  let text = ''
  for (let index = 0; index < children.length; index += 1) {
    const link = superscriptLinkAt(children, index, richEditorSource)
    if (link) {
      text += link.label
      index = link.lastChild
    } else {
      text += markdownAstNodeToText(children[index], richEditorSource)
    }
  }
  return text
}

/** The `<sup><a href>label</a></sup>` run starting at this child, which the rich editor renders as its label. */
function superscriptLinkAt(
  children: MarkdownAstNode[],
  index: number,
  source: string | undefined
): { label: string; lastChild: number } | null {
  const start = children[index].position?.start.offset
  if (source === undefined || start === undefined || children[index].type !== 'html') {
    return null
  }
  const link = matchHtmlSuperscriptLinkSource(source, start)
  const lastChild = link
    ? children.findIndex((child, at) => at > index && child.position?.end.offset === link.end)
    : -1
  return link && lastChild !== -1 ? { label: link.value.label, lastChild } : null
}

// Hoist frozen parser so TOC rebuilds reuse the assembled micromark/mdast pipeline.
const markdownTocParser = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkCjkFriendly)
  .use(remarkFrontmatter, MARKDOWN_FRONT_MATTER_FORMATS)
  .freeze()

export function buildMarkdownTableOfContents(markdown: string): MarkdownTocItem[] {
  const slugger = new MarkdownHeadingSlugger()
  const root = { id: 'toc-root', level: 1 as const, title: '', children: [] }
  const stack: MarkdownTocItem[] = [root]

  // Use the parser so TOC headings match rendered setext/GFM/entity behavior.
  const tree = markdownTocParser.parse(markdown)

  function visit(node: MarkdownAstNode): void {
    if (node.type === 'heading' && typeof node.depth === 'number') {
      // Why: rehype-slug slugs the raw text of every heading, h6 and empty ones included.
      const text = markdownAstNodeToText(node)
      const id = slugger.slug(text)
      const richEditorTitle = foldWhitespace(markdownAstNodeToText(node, markdown))
      // Why: a heading made only of raw HTML has no rendered text, so it keeps its source as the label.
      const title = foldWhitespace(text) || richEditorTitle
      if (richEditorTitle && isMarkdownTocLevel(node.depth)) {
        const item = { children: [], id, level: node.depth, title }
        appendTocItem(stack, richEditorTitle === title ? item : { ...item, richEditorTitle })
      }
    }
    for (const child of node.children ?? []) {
      visit(child)
    }
  }

  visit(tree)

  return root.children
}
