import remarkCjkFriendly from 'remark-cjk-friendly/parseOnly'
import remarkFrontmatter from 'remark-frontmatter'
import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { default as MarkdownHeadingSlugger } from 'github-slugger'
import { MARKDOWN_FRONT_MATTER_FORMATS } from '../source-scanning/markdown-frontmatter'
import { normalizeMarkdownTocTitle, stripInlineMarkdownForToc } from './markdown-toc-text'

export { normalizeMarkdownTocTitle, stripInlineMarkdownForToc }

export type MarkdownTocLevel = 1 | 2 | 3 | 4 | 5

export type MarkdownTocItem = {
  children: MarkdownTocItem[]
  id: string
  level: MarkdownTocLevel
  title: string
}

function isMarkdownTocLevel(value: number): value is MarkdownTocLevel {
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

function appendTocItem(stack: MarkdownTocItem[], item: MarkdownTocItem): void {
  nearestParent(stack, item.level).children.push(item)
  Reflect.set(stack, item.level, item)
  stack.length = item.level + 1
}

type MarkdownAstNode = {
  alt?: string | null
  children?: MarkdownAstNode[]
  depth?: number
  identifier?: string
  type?: string
  value?: string
}

// Why: the preview renders a footnote reference as its number, in order of first use, and
// rehype-slug slugs that number as part of the heading text.
function footnoteReferenceNumber(node: MarkdownAstNode, numbers: Map<string, number>): string {
  const id = node.identifier ?? ''
  const number = numbers.get(id) ?? numbers.size + 1
  numbers.set(id, number)
  return String(number)
}
// Why: mirror the heading text rehype-slug sees: mdast-util-to-string@4.0.0, except inline-code
// line breaks become spaces as mdast-util-to-hast renders them. Kept local to avoid the dependency.
// A null footnotes map leaves footnote numbers out, for the visible title.
function markdownAstNodeToText(
  node: MarkdownAstNode,
  footnotes: Map<string, number> | null
): string {
  if (node.type === 'footnoteReference') {
    return footnotes ? footnoteReferenceNumber(node, footnotes) : ''
  }
  if (typeof node.value === 'string') {
    return node.type === 'inlineCode' ? node.value.replace(/\r?\n|\r/g, ' ') : node.value
  }
  if (typeof node.alt === 'string') {
    return node.alt
  }
  return (node.children ?? []).map((child) => markdownAstNodeToText(child, footnotes)).join('')
}

export function buildMarkdownTableOfContents(markdown: string): MarkdownTocItem[] {
  const slugger = new MarkdownHeadingSlugger()
  const root = { id: 'toc-root', level: 1 as const, title: '', children: [] }
  const stack: MarkdownTocItem[] = [root]

  // Use the parser so TOC headings match rendered setext/GFM/entity behavior.
  const tree = unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkCjkFriendly)
    .use(remarkFrontmatter, MARKDOWN_FRONT_MATTER_FORMATS)
    .parse(markdown)

  const footnotes = new Map<string, number>()
  function visit(node: MarkdownAstNode): void {
    if (node.type === 'footnoteReference') {
      footnoteReferenceNumber(node, footnotes)
    }
    if (node.type === 'heading' && typeof node.depth === 'number') {
      // Why: rehype-slug slugs the raw text of every heading, h6 and empty ones included.
      const id = slugger.slug(markdownAstNodeToText(node, footnotes))
      const title = normalizeMarkdownTocTitle(markdownAstNodeToText(node, null))
      if (title && isMarkdownTocLevel(node.depth)) {
        appendTocItem(stack, { children: [], id, level: node.depth, title })
      }
    }
    for (const child of node.children ?? []) {
      visit(child)
    }
  }

  visit(tree)

  return root.children
}
