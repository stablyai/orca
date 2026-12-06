import type { Editor } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import type { Root, RootContent } from 'mdast'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { readRichMarkdownTopLevelSources } from '../document/rich-markdown-block-source'

export type RichMarkdownSourceLine = {
  /** Document position of the numbered node. */
  pos: number
  /** One-based line in the file. */
  line: number
}

// Lists and quotes only: other blocks take their top-level line without a parse.
const containerParser = unified().use(remarkParse).use(remarkGfm).use(remarkMath)
const CONTAINER_TREE_CACHE_LIMIT = 256
const containerTrees = new Map<string, Root>()

const MDAST_TYPE_BY_NODE_TYPE: Readonly<Record<string, string>> = {
  paragraph: 'paragraph',
  heading: 'heading',
  codeBlock: 'code',
  table: 'table',
  horizontalRule: 'thematicBreak',
  blockquote: 'blockquote',
  bulletList: 'list',
  orderedList: 'list',
  taskList: 'list',
  listItem: 'listItem',
  taskItem: 'listItem'
}

const CONTAINER_NODE_TYPES = new Set([
  'blockquote',
  'bulletList',
  'orderedList',
  'taskList',
  'listItem',
  'taskItem'
])

/**
 * First source line of each numbered block, read from the exact source the document was parsed
 * from. Null when the source cannot be split into the document's blocks; containers whose
 * structure disagrees with the source keep only their first line rather than guess the rest.
 */
export function buildRichMarkdownSourceLines(
  editor: Editor,
  source: string,
  lineOffset: number
): RichMarkdownSourceLine[] | null {
  const topLevel = readRichMarkdownTopLevelSources(editor, source)
  if (!topLevel) {
    return null
  }
  const lines: RichMarkdownSourceLine[] = []
  editor.state.doc.forEach((node, pos, index) => {
    const block = topLevel[index]
    // Blank-line paragraphs and the trailing click target have no source line of their own.
    if (!block || block.source === '') {
      return
    }
    const sourceLine = block.line + lineOffset
    if (!CONTAINER_NODE_TYPES.has(node.type.name)) {
      addBlockLine(lines, node, pos, sourceLine)
      return
    }
    const parsed = parseContainer(block.source).children
    const container = parsed.length === 1 ? parsed[0] : undefined
    if (
      !container ||
      !isSameBlock(node, container) ||
      !mapChildren(node, pos, container, sourceLine, lines)
    ) {
      addFirstTextblockLine(lines, node, pos, sourceLine)
    }
  })
  return lines
}

function mapNode(
  node: ProseMirrorNode,
  pos: number,
  mdNode: RootContent,
  sourceLine: number,
  lines: RichMarkdownSourceLine[]
): void {
  const line = sourceLine + (mdNode.position?.start.line ?? 1) - 1
  if (!CONTAINER_NODE_TYPES.has(node.type.name)) {
    addBlockLine(lines, node, pos, line)
    return
  }
  if (!mapChildren(node, pos, mdNode, sourceLine, lines)) {
    addFirstTextblockLine(lines, node, pos, line)
  }
}

/** Maps children pairwise; false, emitting nothing, when the two trees disagree. */
function mapChildren(
  node: ProseMirrorNode,
  pos: number,
  mdNode: RootContent,
  sourceLine: number,
  lines: RichMarkdownSourceLine[]
): boolean {
  const mdChildren: readonly RootContent[] = 'children' in mdNode ? mdNode.children : []
  if (node.childCount !== mdChildren.length) {
    return false
  }
  for (let index = 0; index < node.childCount; index += 1) {
    if (!isSameBlock(node.child(index), mdChildren[index])) {
      return false
    }
  }
  node.forEach((child, offset, index) => {
    mapNode(child, pos + 1 + offset, mdChildren[index], sourceLine, lines)
  })
  return true
}

function isSameBlock(node: ProseMirrorNode, mdNode: RootContent): boolean {
  return MDAST_TYPE_BY_NODE_TYPE[node.type.name] === mdNode.type && mdNode.position !== undefined
}

function addBlockLine(
  lines: RichMarkdownSourceLine[],
  node: ProseMirrorNode,
  pos: number,
  line: number
): void {
  if (node.type.name === 'horizontalRule' || (node.isTextblock && node.content.size === 0)) {
    return
  }
  if (node.type.name === 'table') {
    // Tables number their header row; the first cell's paragraph carries it.
    addFirstTextblockLine(lines, node, pos, line)
    return
  }
  lines.push({ pos, line })
}

function addFirstTextblockLine(
  lines: RichMarkdownSourceLine[],
  node: ProseMirrorNode,
  pos: number,
  line: number
): void {
  let found = false
  node.descendants((child, childPos) => {
    if (found) {
      return false
    }
    if (child.isTextblock) {
      found = true
      if (child.content.size > 0) {
        lines.push({ pos: pos + 1 + childPos, line })
      }
      return false
    }
    return true
  })
}

function parseContainer(source: string): Root {
  const cached = containerTrees.get(source)
  if (cached) {
    return cached
  }
  const tree = containerParser.parse(source)
  if (containerTrees.size >= CONTAINER_TREE_CACHE_LIMIT) {
    containerTrees.delete(containerTrees.keys().next().value!)
  }
  containerTrees.set(source, tree)
  return tree
}
