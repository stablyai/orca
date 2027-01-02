import remarkCjkFriendly from 'remark-cjk-friendly/parseOnly'
import remarkFrontmatter from 'remark-frontmatter'
import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { default as MarkdownHeadingSlugger } from 'github-slugger'
import { MARKDOWN_FRONT_MATTER_FORMATS } from '../source-scanning/markdown-frontmatter'
import { remarkCjkStrikethrough } from '#shared/markdown/remark-cjk-emphasis'
import { foldWhitespace } from '#shared/text/whitespace-folding'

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

type MarkdownAstNode = {
  alt?: string | null
  children?: MarkdownAstNode[]
  depth?: number
  type?: string
  value?: string
}

// Why: mirror the heading text rehype-slug sees: mdast-util-to-string@4.0.0, except inline-code
// line breaks become spaces as mdast-util-to-hast renders them, and raw HTML tags, which rehype-raw
// turns into elements, add no text. Kept local to avoid the dependency.
function markdownAstNodeToText(node: MarkdownAstNode, keepHtml = false): string {
  if (node.type === 'html' && !keepHtml) {
    return ''
  }
  if (typeof node.value === 'string') {
    return node.type === 'inlineCode' ? node.value.replace(/\r?\n|\r/g, ' ') : node.value
  }
  if (typeof node.alt === 'string') {
    return node.alt
  }
  return (node.children ?? []).map((child) => markdownAstNodeToText(child, keepHtml)).join('')
}

// Hoist frozen parser so TOC rebuilds reuse the assembled micromark/mdast pipeline.
const markdownTocParser = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkCjkFriendly)
  .use(remarkCjkStrikethrough)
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
      // Why: a heading made only of raw HTML has no rendered text, so its source labels it.
      const title = foldWhitespace(text) || foldWhitespace(markdownAstNodeToText(node, true))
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
