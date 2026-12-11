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

export type MarkdownAstNode = {
  alt?: string | null
  children?: MarkdownAstNode[]
  depth?: number
  position?: { start: { offset?: number } }
  type?: string
  value?: string
}

// Why: mirror the heading text rehype-slug sees: mdast-util-to-string@4.0.0, except inline-code
// line breaks become spaces as mdast-util-to-hast renders them. Kept local to avoid the dependency.
function markdownAstNodeToText(node: MarkdownAstNode): string {
  if (typeof node.value === 'string') {
    return node.type === 'inlineCode' ? node.value.replace(/\r?\n|\r/g, ' ') : node.value
  }
  if (typeof node.alt === 'string') {
    return node.alt
  }
  return (node.children ?? []).map((child) => markdownAstNodeToText(child)).join('')
}

// Use the parser so TOC headings match rendered setext/GFM/entity behavior.
function parseMarkdownOutlineTree(markdown: string): MarkdownAstNode {
  return unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkCjkFriendly)
    .use(remarkFrontmatter, MARKDOWN_FRONT_MATTER_FORMATS)
    .parse(markdown)
}

/**
 * The rich outline's heading titles, keyed by each heading's source offset. The preview outline
 * uses them so its visible titles are exactly what the rich outline shows.
 */
export function markdownOutlineHeadingTitles(markdown: string): Map<number, string> {
  const titles = new Map<number, string>()
  const visit = (node: MarkdownAstNode): void => {
    const offset = node.position?.start.offset
    if (node.type === 'heading' && offset !== undefined) {
      titles.set(offset, normalizeMarkdownTocTitle(markdownAstNodeToText(node)))
    }
    for (const child of node.children ?? []) {
      visit(child)
    }
  }
  visit(parseMarkdownOutlineTree(markdown))
  return titles
}

export function buildMarkdownTableOfContents(markdown: string): MarkdownTocItem[] {
  const slugger = new MarkdownHeadingSlugger()
  const root = { id: 'toc-root', level: 1 as const, title: '', children: [] }
  const stack: MarkdownTocItem[] = [root]

  // Use the parser so TOC headings match rendered setext/GFM/entity behavior.
  const tree = parseMarkdownOutlineTree(markdown)

  function visit(node: MarkdownAstNode): void {
    if (node.type === 'heading' && typeof node.depth === 'number') {
      // Why: rehype-slug slugs the raw text of every heading, h6 and empty ones included.
      const text = markdownAstNodeToText(node)
      const id = slugger.slug(text)
      const title = normalizeMarkdownTocTitle(text)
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
