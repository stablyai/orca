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

// Why: unclosed raw HTML (`## The <table> tag`) can pull later blocks into a heading; its title ends there.
const TITLE_ENDING_TAGS = new Set(
  'h1 h2 h3 h4 h5 h6 p ul ol dl pre blockquote table hr details section figure'.split(' ')
)

// Footnote numbers are rendered-only markers, so the title reads as the author wrote it.
function headingTitleText(heading: Element): string {
  let text = ''
  let ended = false
  const append = (node: Nodes): void => {
    if (ended) {
      return
    }
    if (node.type === 'text') {
      text += node.value
      return
    }
    if (node.type !== 'element' || node.properties.dataFootnoteRef !== undefined) {
      return
    }
    if (TITLE_ENDING_TAGS.has(node.tagName)) {
      ended = true
    } else if (node.tagName === 'img') {
      text += String(node.properties.alt ?? '')
    } else if (node.tagName === 'br') {
      text += ' '
    } else {
      const wrap = isInlineMath(node) ? '$' : node.tagName === 'div' ? ' ' : ''
      text += wrap
      node.children.forEach(append)
      text += wrap
    }
  }
  heading.children.forEach(append)
  return text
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
      }
    }
    if ('children' in node) {
      node.children.forEach(visit)
    }
  }
  visit(normalizeMarkdownPreviewTree(transformed))

  return root.children
}
