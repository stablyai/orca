import type { Element, Nodes } from 'hast'
import type { Heading, Nodes as MarkdownNodes } from 'mdast'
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
  type MarkdownTocItem
} from './markdown-table-of-contents'
import { foldWhitespace } from '../../../../../../shared/text/whitespace-folding'

function collectMarkdownHeadings(node: MarkdownNodes, headings: Map<number, Heading>): void {
  if (node.type === 'heading' && node.position?.start.offset !== undefined) {
    headings.set(node.position.start.offset, node)
  }
  if ('children' in node) {
    for (const child of node.children) {
      collectMarkdownHeadings(child, headings)
    }
  }
}

// The heading as typed, for headings whose rendered text is empty (`## <hr>`).
function markdownSourceText(node: MarkdownNodes): string {
  if ('value' in node) {
    return node.value
  }
  if (node.type === 'image') {
    return node.alt ?? ''
  }
  return 'children' in node ? node.children.map(markdownSourceText).join('') : ''
}

function isInlineMath(node: Element): boolean {
  const className = node.properties.className
  return node.tagName === 'code' && Array.isArray(className) && className.includes('language-math')
}

const SPACED_TAGS = new Set(
  'br hr p div ul ol li dl dt dd pre blockquote table tr td th details summary section figure'.split(
    ' '
  )
)

/**
 * The rendered heading text, minus footnote numbers (rendered-only markers). Why: unclosed raw
 * HTML (`## The <table> tag`) can pull later blocks into the heading; text from past the Markdown
 * heading's own source is not its title.
 */
function headingTitleText(heading: Element, sourceEnd: number): string {
  let text = ''
  let ended = false
  const append = (node: Nodes): void => {
    const start = node.position?.start.offset
    // The generated footnote section has no source position, so it is cut by its marker.
    const generated =
      node.type === 'element' &&
      node.properties.dataFootnotes !== undefined &&
      node.position === undefined
    if (ended || generated || (start !== undefined && start >= sourceEnd)) {
      ended = true
      return
    }
    if (node.type === 'text') {
      text += node.value
      return
    }
    if (node.type !== 'element' || node.properties.dataFootnoteRef !== undefined) {
      return
    }
    if (node.tagName === 'img') {
      text += String(node.properties.alt ?? '')
      return
    }
    const wrap = isInlineMath(node) ? '$' : SPACED_TAGS.has(node.tagName) ? ' ' : ''
    text += wrap
    node.children.forEach(append)
    text += wrap
  }
  heading.children.forEach(append)
  return text
}

const previewTocProcessor = unified().use(remarkParse).use(MARKDOWN_REMARK_PLUGINS).freeze()

/**
 * The preview's outline, from one pass of the preview's own pipeline: ids are the ones rehype-slug
 * gives the rendered headings. Raw HTML headings and the footnote label keep their slugs but get
 * no entry, as they have no Markdown heading.
 */
export function buildMarkdownPreviewTableOfContents(markdown: string): MarkdownTocItem[] {
  const transformed = previewTocProcessor.runSync(previewTocProcessor.parse(markdown), markdown)
  if (!isMarkdownRoot(transformed)) {
    return []
  }
  const markdownHeadings = new Map<number, Heading>()
  collectMarkdownHeadings(transformed, markdownHeadings)
  const root = { id: 'toc-root', level: 1 as const, title: '', children: [] }
  const stack: MarkdownTocItem[] = [root]

  const visit = (node: Nodes): void => {
    if (node.type === 'element') {
      const level = Number(/^h(\d)$/.exec(node.tagName)?.[1])
      const id = node.properties.id
      const heading = markdownHeadings.get(node.position?.start.offset ?? -1)
      const sourceEnd = heading?.position?.end.offset
      // Why: an empty slug (`## ???`) still renders id="", which the anchor lookup resolves.
      if (
        isMarkdownTocLevel(level) &&
        typeof id === 'string' &&
        heading &&
        sourceEnd !== undefined
      ) {
        const title =
          foldWhitespace(headingTitleText(node, sourceEnd)) ||
          foldWhitespace(markdownSourceText(heading))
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
