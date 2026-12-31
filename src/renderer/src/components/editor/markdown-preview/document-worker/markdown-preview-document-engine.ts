import type { Root, RootContent } from 'hast'
import { collectMarkdownPreviewTextRuns } from '../search/markdown-preview-text-runs'
import { isPierreHighlightsReady } from '@/lib/syntax-highlighting/pierre-highlights-loader'
import { yieldToEventLoop } from '#shared/concurrency/event-loop-yield'
import { isClipboardTextByteLengthOverLimit } from '#shared/clipboard/clipboard-text'
import {
  findTextMatchRanges,
  isTextSearchQueryTooLarge as isMarkdownPreviewSearchQueryTooLarge
} from '#shared/text-search/text-match-ranges'
import {
  markdownPreviewBlockHasMath,
  parseMarkdownPreviewDocument,
  renderMarkdownPreviewBlock
} from './markdown-preview-document-tree'
import {
  countMarkdownPreviewNodes,
  isMarkdownPreviewBlockTooLarge
} from '../render-tree/markdown-preview-tree-content'
import {
  LARGE_MARKDOWN_PREVIEW_MAX_BYTES,
  MARKDOWN_PREVIEW_VIEWPORT_MAX_NODES,
  MARKDOWN_PREVIEW_MAX_REQUESTED_BLOCKS,
  MARKDOWN_PREVIEW_MAX_SEARCH_MATCHES,
  MARKDOWN_PREVIEW_SEARCH_TEXT_MAX_BYTES,
  MARKDOWN_PREVIEW_SEARCH_TEXT_MAX_NODES,
  type MarkdownPreviewRenderedBlock,
  type MarkdownPreviewDocumentMatch
} from './markdown-preview-document-types'

function hasMermaidLabel(classes: string): boolean {
  return classes.includes('language-mermaid') || /^language-mermaid(?:,|$)/i.test(classes)
}

function collectTextNodes(root: Root | RootContent, values: string[]): void {
  collectMarkdownPreviewTextRuns<Root | RootContent, string>(
    root,
    (node) => {
      if (node.type === 'text') {
        return { text: node.value }
      }
      if (node.type === 'root') {
        return { tag: 'root', children: node.children }
      }
      if (
        node.type !== 'element' ||
        node.tagName === 'math' ||
        node.tagName === 'svg' ||
        (node.tagName === 'code' && hasMermaidLabel(node.properties.className?.toString() ?? ''))
      ) {
        return null
      }
      return { tag: node.tagName, children: node.children }
    },
    (parts) => {
      const text = parts.join('')
      if (text.trim()) {
        values.push(text)
      }
    }
  )
}

function hasPreCode(node: Root | Root['children'][number]): boolean {
  if (node.type !== 'element') {
    return false
  }
  if (node.tagName === 'pre') {
    return node.children.some((child) => child.type === 'element' && child.tagName === 'code')
  }
  return node.children.some(hasPreCode)
}

export class MarkdownPreviewDocumentEngine {
  private tree: Root | null = null
  private readonly cache = new Map<number, MarkdownPreviewRenderedBlock>()
  private readonly searchText = new Map<number, string[]>()
  private searchTextBytes = 0
  private searchTextNodes = 0
  private searchIndexFailed = false
  private searchRevision = 0
  private cssHighlights = false

  usesCssHighlights(): boolean {
    return this.cssHighlights
  }

  load(content: string, options?: { useCssHighlights?: boolean }) {
    this.searchRevision += 1
    this.tree = null
    this.cache.clear()
    this.searchText.clear()
    this.searchTextBytes = 0
    this.searchTextNodes = 0
    this.searchIndexFailed = false
    this.cssHighlights = options?.useCssHighlights === true
    if (isClipboardTextByteLengthOverLimit(content, LARGE_MARKDOWN_PREVIEW_MAX_BYTES)) {
      throw new Error('Document exceeds the preview size limit.')
    }
    const { tree, document } = parseMarkdownPreviewDocument(content)
    this.tree = tree
    return document
  }

  private render(index: number): MarkdownPreviewRenderedBlock {
    const existing = this.cache.get(index)
    if (existing) {
      this.cache.delete(index)
      this.cache.set(index, existing)
      return existing
    }
    const block = this.compile(index)
    const source = this.tree?.children[index]
    if (this.cssHighlights || isPierreHighlightsReady() || !source || !hasPreCode(source)) {
      this.cache.set(index, block)
    }
    while (this.cache.size > 64) {
      const oldest = this.cache.keys().next().value
      if (oldest !== undefined) {
        this.cache.delete(oldest)
      }
    }
    return block
  }

  private compile(index: number): MarkdownPreviewRenderedBlock {
    const node = this.tree?.children[index]
    if (!node) {
      throw new Error('Invalid preview block.')
    }
    const block = renderMarkdownPreviewBlock(node, index, {
      skipCodeHighlightSpans: this.cssHighlights
    })
    if (block.oversized) {
      block.tree = { type: 'root', children: [] }
    }
    return block
  }

  private searchableText(index: number): string[] {
    const existing = this.searchText.get(index)
    if (existing) {
      return existing
    }
    const values: string[] = []
    // Searching must not evict or reorder the viewport's rendered-block cache.
    const source = this.tree?.children[index]
    if (!source) {
      throw new Error('Invalid preview block.')
    }
    if (!isMarkdownPreviewBlockTooLarge(source)) {
      collectTextNodes(
        markdownPreviewBlockHasMath(source)
          ? (this.cache.get(index) ?? this.compile(index)).tree
          : source,
        values
      )
    }
    const bytes = values.reduce((total, value) => total + value.length * 2, 0)
    if (
      this.searchTextBytes + bytes > MARKDOWN_PREVIEW_SEARCH_TEXT_MAX_BYTES ||
      this.searchTextNodes + values.length > MARKDOWN_PREVIEW_SEARCH_TEXT_MAX_NODES
    ) {
      this.searchIndexFailed = true
      throw new Error('Document exceeds the preview search limit.')
    }
    this.searchText.set(index, values)
    this.searchTextBytes += bytes
    this.searchTextNodes += values.length
    return values
  }

  cancelSearch(): void {
    this.searchRevision += 1
  }

  hasCodeBlocks(indices: number[]): boolean {
    return indices.some((index) => {
      const node = this.tree?.children[index]
      return node ? hasPreCode(node) : false
    })
  }

  blocks(indices: number[]): MarkdownPreviewRenderedBlock[] {
    if (
      indices.length > MARKDOWN_PREVIEW_MAX_REQUESTED_BLOCKS ||
      indices.some(
        (index) =>
          !Number.isInteger(index) || index < 0 || index >= (this.tree?.children.length ?? 0)
      )
    ) {
      throw new Error('Invalid preview viewport.')
    }
    let remaining = MARKDOWN_PREVIEW_VIEWPORT_MAX_NODES
    return [...new Set(indices)].map((index) => {
      const block = this.render(index)
      const count = countMarkdownPreviewNodes(block.tree, remaining)
      if (count > remaining) {
        return { index, tree: { type: 'root' as const, children: [] }, oversized: true }
      }
      remaining -= count
      return block
    })
  }

  async search(
    query: string
  ): Promise<{ matches: MarkdownPreviewDocumentMatch[]; truncated: boolean } | null> {
    const revision = ++this.searchRevision
    const matches: MarkdownPreviewDocumentMatch[] = []
    if (!query || isMarkdownPreviewSearchQueryTooLarge(query)) {
      return { matches, truncated: false }
    }
    if (this.searchIndexFailed) {
      throw new Error('Document exceeds the preview search limit.')
    }
    for (let blockIndex = 0; blockIndex < (this.tree?.children.length ?? 0); blockIndex += 1) {
      if (revision !== this.searchRevision) {
        return null
      }
      const values = this.searchableText(blockIndex)
      let occurrence = 0
      for (const value of values) {
        for (const _range of findTextMatchRanges(value, query, { foldFinalSigma: true })) {
          if (matches.length >= MARKDOWN_PREVIEW_MAX_SEARCH_MATCHES) {
            return { matches, truncated: true }
          }
          matches.push({ block: blockIndex, occurrence: occurrence++ })
        }
      }
      if (blockIndex % 16 === 15) {
        await yieldToEventLoop()
      }
    }
    return revision === this.searchRevision ? { matches, truncated: false } : null
  }
}
