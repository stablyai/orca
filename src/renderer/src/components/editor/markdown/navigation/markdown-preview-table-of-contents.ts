import type { Nodes } from 'hast'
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
  markdownAstNodeToText,
  normalizeMarkdownTocTitle,
  type MarkdownAstNode,
  type MarkdownTocItem
} from './markdown-table-of-contents'

const MATH_FENCE = /\$+/y

// Why: titles show math as typed, as the rich outline shows it.
function mathAsTyped(node: MarkdownAstNode, markdown: string): string | undefined {
  MATH_FENCE.lastIndex = node.position?.start.offset ?? -1
  const fence = node.type === 'inlineMath' ? MATH_FENCE.exec(markdown)?.[0] : undefined
  return fence ? `${fence}${node.value ?? ''}${fence}` : undefined
}

/** Rich-outline titles of the Markdown headings, by source offset. */
function headingTitles(node: MarkdownAstNode, markdown: string, titles: Map<number, string>): void {
  const offset = node.position?.start.offset
  if (node.type === 'heading' && offset !== undefined) {
    titles.set(
      offset,
      normalizeMarkdownTocTitle(
        markdownAstNodeToText(node, (child) => mathAsTyped(child, markdown))
      )
    )
  }
  for (const child of node.children ?? []) {
    headingTitles(child, markdown, titles)
  }
}

/**
 * The preview's outline. Ids are the ones rehype-slug gave the rendered headings, so footnote
 * numbers, raw HTML and math count exactly as the preview renders them; titles stay as the rich
 * outline's. Raw HTML headings and the footnote label keep their slugs but get no entry.
 */
export function buildMarkdownPreviewTableOfContents(markdown: string): MarkdownTocItem[] {
  const processor = unified().use(remarkParse).use(MARKDOWN_REMARK_PLUGINS)
  const transformed = processor.runSync(processor.parse(markdown), markdown)
  if (!isMarkdownRoot(transformed)) {
    return []
  }
  const titles = new Map<number, string>()
  headingTitles(transformed, markdown, titles)
  const root = { id: 'toc-root', level: 1 as const, title: '', children: [] }
  const stack: MarkdownTocItem[] = [root]

  const visit = (node: Nodes): void => {
    if (node.type === 'element') {
      const level = /^h([1-5])$/.exec(node.tagName)?.[1]
      const id = node.properties.id
      const title = titles.get(node.position?.start.offset ?? -1)
      // Why: an image-only heading renders id="", which no click can scroll to.
      if (level && typeof id === 'string' && id && title) {
        const depth = Number(level)
        if (isMarkdownTocLevel(depth)) {
          appendTocItem(stack, { children: [], id, level: depth, title })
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
