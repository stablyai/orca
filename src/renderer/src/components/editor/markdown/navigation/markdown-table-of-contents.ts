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

// Why: mirror the heading text rehype-slug sees: mdast-util-to-string@4.0.0, except inline-code
// line breaks become spaces as mdast-util-to-hast renders them, and — when the caller resolves
// them — a rendered footnote reference contributes its reference number. Kept local to avoid the dependency.
function markdownAstNodeToText(
  node: MarkdownAstNode,
  footnoteNumberOf?: (identifier: string) => string
): string {
  if (typeof node.value === 'string') {
    return node.type === 'inlineCode' ? node.value.replace(/\r?\n|\r/g, ' ') : node.value
  }
  if (typeof node.alt === 'string') {
    return node.alt
  }
  if (node.type === 'footnoteReference' && typeof node.identifier === 'string') {
    return footnoteNumberOf?.(node.identifier) ?? ''
  }
  return (node.children ?? [])
    .map((child) => markdownAstNodeToText(child, footnoteNumberOf))
    .join('')
}

export function buildMarkdownTableOfContents(markdown: string): MarkdownTocItem[] {
  const slugger = new MarkdownHeadingSlugger()
  const root = { id: 'toc-root', level: 1 as const, title: '', children: [] }
  const stack: MarkdownTocItem[] = [root]

  // Rendered footnote references repeat their first-appearance number, so the TOC slugs what rehype-slug slugs.
  const footnoteNumbers = new Map<string, string>()
  let nextFootnoteNumber = 1
  const footnoteNumberOf = (identifier: string): string => {
    const assigned = footnoteNumbers.get(identifier)
    if (assigned) {
      return assigned
    }
    const number = String(nextFootnoteNumber)
    nextFootnoteNumber += 1
    footnoteNumbers.set(identifier, number)
    return number
  }

  // Use the parser so TOC headings match rendered setext/GFM/entity behavior.
  const tree = unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkCjkFriendly)
    .use(remarkFrontmatter, MARKDOWN_FRONT_MATTER_FORMATS)
    .parse(markdown)

  function visit(node: MarkdownAstNode): void {
    if (node.type === 'heading' && typeof node.depth === 'number') {
      // Why: rehype-slug slugs the raw text of every heading, h6 and empty ones included; a
      // rendered footnote reference is part of that text, while the label stays without it.
      const slugText = markdownAstNodeToText(node, footnoteNumberOf)
      const id = slugger.slug(slugText)
      const title = normalizeMarkdownTocTitle(markdownAstNodeToText(node))
      if (title && isMarkdownTocLevel(node.depth)) {
        appendTocItem(stack, { children: [], id, level: node.depth, title })
      }
    } else if (node.type === 'footnoteReference' && typeof node.identifier === 'string') {
      footnoteNumberOf(node.identifier)
    }
    for (const child of node.children ?? []) {
      visit(child)
    }
  }

  visit(tree)

  return root.children
}
