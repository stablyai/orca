import type { Editor, JSONContent } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import type { DiffComment } from '../../../../../../shared/file-review/diff-comment-types'
import {
  readRichMarkdownCommittedBlocks,
  type RichMarkdownCommittedBlocks
} from '../document/rich-markdown-source-blocks'
import { countRichMarkdownReviewMarkdownLines } from './rich-markdown-review-line-count'

export type RichMarkdownCommentBlock = {
  key: string
  startLine: number
  endLine: number
  from: number
  to: number
}

function serializeRichMarkdownNodes(editor: Editor, nodes: ProseMirrorNode[]): string {
  const content = nodes.map((node): JSONContent => node.toJSON())
  return (editor.markdown?.serialize({ type: 'doc', content }) ?? '').trimEnd()
}

type RichMarkdownCommentBlockCounts = {
  sources: WeakMap<ProseMirrorNode, number>
  nodes: WeakMap<ProseMirrorNode, number>
  separators: WeakMap<ProseMirrorNode, WeakMap<ProseMirrorNode, number>>
}

function createCommentBlockCounts(): RichMarkdownCommentBlockCounts {
  return { sources: new WeakMap(), nodes: new WeakMap(), separators: new WeakMap() }
}

// The file keeps its own spacing and style, which the serialized document does not have.
function seedSourceLineCounts(
  counts: RichMarkdownCommentBlockCounts,
  { blocks }: RichMarkdownCommittedBlocks
): void {
  for (const [index, { node, source }] of blocks.entries()) {
    counts.sources.set(node, countRichMarkdownReviewMarkdownLines(source))
    const previous = blocks[index - 1]
    if (previous) {
      const lineBreaks = countRichMarkdownReviewMarkdownLines(previous.separator) - 1
      setSeparatorLineCount(counts, previous.node, node, lineBreaks - 1)
    }
  }
}

function setSeparatorLineCount(
  counts: RichMarkdownCommentBlockCounts,
  previous: ProseMirrorNode,
  node: ProseMirrorNode,
  lineCount: number
): void {
  const separatorCounts = counts.separators.get(previous) ?? new WeakMap<ProseMirrorNode, number>()
  counts.separators.set(previous, separatorCounts.set(node, lineCount))
}

function countSerializedNodeLines(
  editor: Editor,
  counts: RichMarkdownCommentBlockCounts,
  node: ProseMirrorNode
): number {
  let lineCount = counts.nodes.get(node)
  if (lineCount === undefined) {
    lineCount = countRichMarkdownReviewMarkdownLines(serializeRichMarkdownNodes(editor, [node]))
    counts.nodes.set(node, lineCount)
  }
  return lineCount
}

function buildCommentBlocksWithCounts(
  editor: Editor,
  counts: RichMarkdownCommentBlockCounts,
  firstLine = 1
): RichMarkdownCommentBlock[] {
  const blocks: RichMarkdownCommentBlock[] = []
  let nextLine = firstLine
  let previousNode: ProseMirrorNode | null = null

  editor.state.doc.forEach((node, nodeOffset, index) => {
    if (previousNode) {
      let separatorLineCount = counts.separators.get(previousNode)?.get(node)
      if (separatorLineCount === undefined) {
        const pairMarkdown = serializeRichMarkdownNodes(editor, [previousNode, node])
        separatorLineCount = Math.max(
          0,
          countRichMarkdownReviewMarkdownLines(pairMarkdown) -
            countSerializedNodeLines(editor, counts, previousNode) -
            countSerializedNodeLines(editor, counts, node)
        )
        setSeparatorLineCount(counts, previousNode, node, separatorLineCount)
      }
      nextLine += separatorLineCount
    }
    const nodeLineCount = counts.sources.get(node) ?? countSerializedNodeLines(editor, counts, node)
    const startLine = nextLine
    const endLine = Math.max(startLine, startLine + nodeLineCount - 1)
    const from = nodeOffset + 1
    blocks.push({
      key: `${index}:${startLine}-${endLine}`,
      startLine,
      endLine,
      from,
      to: from + Math.max(0, node.nodeSize - 1)
    })
    nextLine = endLine + 1
    previousNode = node
  })

  if (blocks.length === 0) {
    blocks.push({ key: 'empty:1-1', startLine: 1, endLine: 1, from: 1, to: 1 })
  }

  return blocks
}

type RichMarkdownCommentBlocksSnapshot = {
  doc: Editor['state']['doc']
  markdown: Editor['markdown']
  serialize: NonNullable<Editor['markdown']>['serialize'] | undefined
  source: RichMarkdownCommittedBlocks | null
  blocks: readonly RichMarkdownCommentBlock[]
  counts: RichMarkdownCommentBlockCounts
}

// Keep only the current document per editor; scrolling changes geometry, not source lines.
type RichMarkdownCommentBlocksCache = WeakMap<Editor, RichMarkdownCommentBlocksSnapshot>
const fileBlocksByEditor: RichMarkdownCommentBlocksCache = new WeakMap()
const serializedBlocksByEditor: RichMarkdownCommentBlocksCache = new WeakMap()

/** Blocks with their lines in the file, as last loaded or committed. */
export function getRichMarkdownCommentBlocks(editor: Editor): readonly RichMarkdownCommentBlock[] {
  return readCommentBlocks(editor, fileBlocksByEditor, readRichMarkdownCommittedBlocks(editor))
}

/** Blocks with their lines in the serialized document, which older notes were stored with. */
export function getRichMarkdownSerializedCommentBlocks(
  editor: Editor
): readonly RichMarkdownCommentBlock[] {
  return readCommentBlocks(editor, serializedBlocksByEditor, null)
}

/** Whether a note may hold a serialized line; every rich-editor note has selected text. */
export function mayCountSerializedLines(
  comment: Pick<DiffComment, 'selectedText' | 'countsFileLines'>
): boolean {
  return Boolean(comment.selectedText?.trim()) && !comment.countsFileLines
}

function readCommentBlocks(
  editor: Editor,
  blocksByEditor: RichMarkdownCommentBlocksCache,
  source: RichMarkdownCommittedBlocks | null
): readonly RichMarkdownCommentBlock[] {
  const doc = editor.state.doc
  const markdown = editor.markdown
  const serialize = markdown?.serialize
  const previous = blocksByEditor.get(editor)
  const cached =
    previous?.markdown === markdown && previous?.serialize === serialize ? previous : undefined
  if (cached?.doc === doc && cached.source === source) {
    return cached.blocks
  }

  // A file that can no longer be split must not keep line counts of its earlier text.
  const reusable = source || !cached?.source ? cached : undefined
  const counts = reusable?.counts ?? createCommentBlockCounts()
  if (source && source !== cached?.source) {
    seedSourceLineCounts(counts, source)
  }
  const firstLine = source ? countRichMarkdownReviewMarkdownLines(source.leading) : 1
  const blocks = buildCommentBlocksWithCounts(editor, counts, firstLine)
  blocksByEditor.set(editor, { doc, markdown, serialize, source, blocks, counts })
  return blocks
}
