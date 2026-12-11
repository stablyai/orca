import type { Element, Nodes } from 'hast'
import type { Nodes as MarkdownNodes } from 'mdast'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { MARKDOWN_REMARK_PLUGINS } from '../../markdown-preview/render-tree/markdown-preview-plugins'
import {
  isMarkdownRoot,
  normalizeMarkdownPreviewTree
} from '../../markdown-preview/document-worker/markdown-preview-document-tree'
import {
  appendTocItem,
  isMarkdownTocLevel,
  normalizeMarkdownTocTitle,
  type MarkdownTocItem
} from './markdown-table-of-contents'

function markdownHeadingOffsets(node: MarkdownNodes, offsets: Set<number>): Set<number> {
  if (node.type === 'heading' && node.position?.start.offset !== undefined) {
    offsets.add(node.position.start.offset)
  }
  if ('children' in node) {
    for (const child of node.children) {
      markdownHeadingOffsets(child, offsets)
    }
  }
  return offsets
}

function isInlineMath(node: Element): boolean {
  const className = node.properties.className
  return node.tagName === 'code' && Array.isArray(className) && className.includes('language-math')
}

// Raw HTML blocks inside a heading render on their own lines, so their text gets a separating space.
const TITLE_BREAKING_TAGS = new Set(['div', 'p', 'li', 'tr', 'td', 'th', 'hr'])

// Why: footnote numbers are rendered-only markers; the title reads as the author wrote it.
function headingTitleText(node: Nodes): string {
  if (node.type === 'text') {
    return node.value
  }
  if (node.type !== 'element') {
    return 'children' in node ? node.children.map(headingTitleText).join('') : ''
  }
  if (node.properties.dataFootnoteRef !== undefined) {
    return ''
  }
  if (node.tagName === 'img') {
    return String(node.properties.alt ?? '')
  }
  if (node.tagName === 'br') {
    return ' '
  }
  const text = node.children.map(headingTitleText).join('')
  if (isInlineMath(node)) {
    return `$${text}$`
  }
  return TITLE_BREAKING_TAGS.has(node.tagName) ? ` ${text} ` : text
}

/**
 * The preview's outline, from one pass of the preview's own pipeline: ids are the ones rehype-slug
 * gives the rendered headings. Raw HTML headings and the footnote label keep their slugs but get
 * no entry, as they have no Markdown heading.
 */
export function buildMarkdownPreviewTableOfContents(markdown: string): MarkdownTocItem[] {
  const processor = unified().use(remarkParse).use(MARKDOWN_REMARK_PLUGINS)
  const transformed = processor.runSync(processor.parse(markdown), markdown)
  if (!isMarkdownRoot(transformed)) {
    return []
  }
  const headingOffsets = markdownHeadingOffsets(transformed, new Set())
  const root = { id: 'toc-root', level: 1 as const, title: '', children: [] }
  const stack: MarkdownTocItem[] = [root]

  const visit = (node: Nodes): void => {
    if (node.type === 'element') {
      const level = Number(/^h(\d)$/.exec(node.tagName)?.[1])
      const id = node.properties.id
      const offset = node.position?.start.offset
      // Why: an empty slug (`## ???`) still renders id="", which the anchor lookup resolves.
      if (
        isMarkdownTocLevel(level) &&
        typeof id === 'string' &&
        offset !== undefined &&
        headingOffsets.has(offset)
      ) {
        const title = normalizeMarkdownTocTitle(headingTitleText(node))
        if (title) {
          appendTocItem(stack, { children: [], id, level, title })
        }
        return
      }
    }
    if ('children' in node) {
      node.children.forEach(visit)
    }
  }
  visit(normalizeMarkdownPreviewTree(transformed))

  return root.children
}
