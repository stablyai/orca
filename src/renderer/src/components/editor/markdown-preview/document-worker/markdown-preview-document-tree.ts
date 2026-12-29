import { getDiffContentSignature } from '../../diff/sections/diff-content-signature'
import type { Root, RootContent, Nodes } from 'hast'
import {
  countMarkdownPreviewNodes,
  getMarkdownPreviewTreeText,
  isMarkdownPreviewBlockTooLarge
} from '../render-tree/markdown-preview-tree-content'

import { splitMarkdownPreviewTable } from '../render-tree/markdown-preview-table-chunks'
import type { Root as MarkdownRoot, Nodes as MarkdownNodes } from 'mdast'
import remarkParse from 'remark-parse'
import remarkRehype from 'remark-rehype'
import rehypeRaw from 'rehype-raw'
import { unified } from 'unified'
import {
  MARKDOWN_REMARK_PLUGINS,
  MARKDOWN_REHYPE_NORMALIZATION_PLUGINS,
  MARKDOWN_REHYPE_EXPANSION_PLUGINS,
  MARKDOWN_REHYPE_MATH_ONLY_EXPANSION_PLUGINS
} from '../render-tree/markdown-preview-plugins'
import {
  MARKDOWN_PREVIEW_DOCUMENT_MAX_NODES,
  MARKDOWN_PREVIEW_BLOCK_MAX_NODES,
  type MarkdownPreviewDocument,
  type MarkdownPreviewRenderedBlock
} from './markdown-preview-document-types'
import type {
  MarkdownTocItem,
  MarkdownTocLevel
} from '../../markdown/navigation/markdown-table-of-contents'

function assertDocumentBudget(tree: MarkdownRoot | Root): void {
  if (
    countMarkdownPreviewNodes(tree, MARKDOWN_PREVIEW_DOCUMENT_MAX_NODES) >
    MARKDOWN_PREVIEW_DOCUMENT_MAX_NODES
  ) {
    throw new Error('Document exceeds the preview complexity limit.')
  }
}

function prepareMarkdownPreviewBlocks(tree: Root): void {
  let expanded = false
  const children: RootContent[] = []
  for (const node of tree.children) {
    if (node.type === 'element' && node.tagName === 'table') {
      const parts = splitMarkdownPreviewTable(node)
      expanded ||= parts.length !== 1 || parts[0] !== node
      for (let i = 0; i < parts.length; i += 1) {
        children.push(parts[i]!)
      }
    } else if (node.type !== 'text' || node.value.trim().length > 0) {
      children.push(node)
    }
  }
  tree.children = children
  if (expanded) {
    assertDocumentBudget(tree)
  }
}

function collectAnchors(node: RootContent, anchors: string[], headings: MarkdownTocItem[]): void {
  if (node.type !== 'element') {
    return
  }
  const id = node.properties.id
  if (typeof id === 'string') {
    anchors.push(id)
    if (/^h[1-5]$/.test(node.tagName)) {
      const level = Number(node.tagName.slice(1))
      if (isTocLevel(level)) {
        headings.push({ id, level, title: getMarkdownPreviewTreeText(node), children: [] })
      }
    }
  }
  for (const child of node.children) {
    collectAnchors(child, anchors, headings)
  }
}

function isTocLevel(level: number): level is MarkdownTocLevel {
  return level >= 1 && level <= 5
}

function nestHeadings(headings: MarkdownTocItem[]): MarkdownTocItem[] {
  const roots: MarkdownTocItem[] = []
  const stack: MarkdownTocItem[] = []
  for (const heading of headings) {
    while ((stack.at(-1)?.level ?? 0) >= heading.level) {
      stack.pop()
    }
    const parent = stack.at(-1)
    if (parent) {
      parent.children.push(heading)
    } else {
      roots.push(heading)
    }
    stack.push(heading)
  }
  return roots
}

function sourceBounds(node: Nodes): { sourceLine: number | null; sourceEndLine: number | null } {
  if (node.position) {
    return { sourceLine: node.position.start.line, sourceEndLine: node.position.end.line }
  }
  const children = 'children' in node ? node.children.map(sourceBounds) : []
  const starts = children.flatMap((child) => (child.sourceLine === null ? [] : [child.sourceLine]))
  const ends = children.flatMap((child) =>
    child.sourceEndLine === null ? [] : [child.sourceEndLine]
  )
  return {
    sourceLine: starts.length
      ? starts.reduce((minimum, line) => Math.min(minimum, line), Infinity)
      : null,
    sourceEndLine: ends.length
      ? ends.reduce((maximum, line) => Math.max(maximum, line), -Infinity)
      : null
  }
}

const previewParser = unified().use(remarkParse).use(MARKDOWN_REMARK_PLUGINS).freeze()
const previewNormalizerWithHtml = unified()
  .use(remarkRehype, { allowDangerousHtml: true })
  .use(rehypeRaw)
  .use(MARKDOWN_REHYPE_NORMALIZATION_PLUGINS)
  .freeze()
const previewNormalizerNoHtml = unified()
  .use(remarkRehype, { allowDangerousHtml: true })
  .use(MARKDOWN_REHYPE_NORMALIZATION_PLUGINS)
  .freeze()

/** The preview's tree before math and code expansion: raw HTML parsed, sanitized, headings slugged. */
export function normalizeMarkdownPreviewTree(
  transformed: MarkdownRoot,
  containsHtml = hasHtml(transformed)
): Root {
  const normalizer = containsHtml ? previewNormalizerWithHtml : previewNormalizerNoHtml
  return normalizer.runSync(transformed)
}

export function parseMarkdownPreviewDocument(content: string): {
  tree: Root
  document: MarkdownPreviewDocument
} {
  const parsed = previewParser.parse(content)
  assertDocumentBudget(parsed)
  // Raw HTML may span Markdown blocks, so normalize it before dividing the document.
  const containsHtml = hasHtml(parsed)
  // Only the remark pass gets the source; rehype-raw would compute positions from it.
  const transformed = previewParser.runSync(parsed, content)
  if (!isMarkdownRoot(transformed)) {
    throw new Error('Invalid preview document.')
  }
  const tree = normalizeMarkdownPreviewTree(transformed, containsHtml)
  assertDocumentBudget(tree)
  prepareMarkdownPreviewBlocks(tree)
  const headings: MarkdownTocItem[] = []
  const blocks = tree.children.map((node, index) => {
    const anchors: string[] = []
    collectAnchors(node, anchors, headings)
    const text = getMarkdownPreviewTreeText(node)
    const start = node.position?.start.offset
    const end = node.position?.end.offset
    const source = start === undefined || end === undefined ? text : content.slice(start, end)
    return {
      index,
      anchors,
      sourceColumn: node.position?.start.column,
      contentSignature: source ? `${source.length}:${getDiffContentSignature(source)}` : undefined,
      estimate: Math.min(1200, Math.max(40, Math.ceil(text.length / 90) * 24 + 32)),
      ...sourceBounds(node)
    }
  })
  return { tree, document: { blocks, toc: nestHeadings(headings) } }
}

function hasHtml(node: MarkdownNodes): boolean {
  if (node.type === 'html') {
    return true
  }
  return 'children' in node && node.children.some((child) => hasHtml(child))
}

const expansion = unified().use(MARKDOWN_REHYPE_EXPANSION_PLUGINS).freeze()
const mathOnlyExpansion = unified().use(MARKDOWN_REHYPE_MATH_ONLY_EXPANSION_PLUGINS).freeze()

export function markdownPreviewBlockHasMath(node: Nodes): boolean {
  if (
    node.type === 'element' &&
    node.properties.className
      ?.toString()
      .match(/(?:^|[, ])(?:language-math|math-inline|math-display)(?:$|[, ])/)
  ) {
    return true
  }
  return 'children' in node && node.children.some(markdownPreviewBlockHasMath)
}

export function renderMarkdownPreviewBlock(
  node: RootContent,
  index: number,
  options?: { skipCodeHighlightSpans?: boolean }
): MarkdownPreviewRenderedBlock {
  const sourceTree: Root = { type: 'root', children: [node] }
  const tooLarge = isMarkdownPreviewBlockTooLarge(node)
  if (tooLarge) {
    return { index, tree: { type: 'root', children: [] }, oversized: true }
  }
  const tree = structuredClone(sourceTree)
  const expanded = (options?.skipCodeHighlightSpans ? mathOnlyExpansion : expansion).runSync(tree)
  if (!isHastRoot(expanded)) {
    throw new Error('Invalid rendered preview block.')
  }
  const oversized =
    countMarkdownPreviewNodes(expanded, MARKDOWN_PREVIEW_BLOCK_MAX_NODES) >
    MARKDOWN_PREVIEW_BLOCK_MAX_NODES
  if (oversized && !markdownPreviewBlockHasMath(node)) {
    return { index, tree: structuredClone(sourceTree), oversized: false }
  }
  return { index, tree: expanded, oversized }
}

export function isMarkdownRoot(node: { type: string }): node is MarkdownRoot {
  return node.type === 'root' && 'children' in node && Array.isArray(node.children)
}

function isHastRoot(node: { type: string }): node is Root {
  return node.type === 'root' && 'children' in node && Array.isArray(node.children)
}
