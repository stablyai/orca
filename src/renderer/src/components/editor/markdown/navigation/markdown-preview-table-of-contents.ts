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
  markdownOutlineHeadingTitles,
  type MarkdownTocItem
} from './markdown-table-of-contents'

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
  // Why: titles come from the rich outline's own parse, so they stay exactly as main shows them.
  const titles = markdownOutlineHeadingTitles(markdown)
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
