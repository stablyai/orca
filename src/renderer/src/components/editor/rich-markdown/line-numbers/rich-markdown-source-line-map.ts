import type { Editor } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import type { Root, RootContent } from 'mdast'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import {
  detailsBodyHtmlToMarkdown,
  extractDetailsSummaryHtml,
  isEditableDetailsHtmlBlock,
  matchDetailsHtmlBlock
} from '../details/details-markdown-html'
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
    if (node.type.name === 'details') {
      mapDetails(node, pos, block.source, sourceLine, lines)
      return
    }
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

/** Numbers a toggle on its opening tag, then its body's blocks; nested toggles recurse. */
function mapDetails(
  node: ProseMirrorNode,
  pos: number,
  source: string,
  sourceLine: number,
  lines: RichMarkdownSourceLine[]
): void {
  lines.push({ pos, line: sourceLine })
  const html = matchDetailsHtmlBlock(source, 0)
  const summary = html ? extractDetailsSummaryHtml(html.inner) : null
  const content = node.lastChild
  if (!html || !summary || node.childCount !== 2 || content?.type.name !== 'detailsContent') {
    return
  }
  const body = html.inner.slice(summary.rawLength)
  const markdown = body.trim()
  // The toggle parser rewrites <p> and <br> bodies, which moves their lines.
  if (detailsBodyHtmlToMarkdown(body) !== markdown) {
    return
  }
  const bodyStart =
    '<details>'.length +
    html.openingAttributes.length +
    summary.rawLength +
    (body.length - body.trimStart().length)
  const bodyLine = sourceLine + source.slice(0, bodyStart).split('\n').length - 1
  const blocks = readDetailsBodyBlocks(markdown)
  const isSame = (child: ProseMirrorNode, index: number): boolean =>
    blocks[index].toggle === undefined
      ? isSameBlock(child, blocks[index].node)
      : child.type.name === 'details'
  if (content.childCount !== blocks.length || !content.children.every(isSame)) {
    return
  }
  const contentPos = pos + 1 + node.child(0).nodeSize
  content.forEach((child, offset, index) => {
    const { node: mdNode, toggle } = blocks[index]
    if (toggle === undefined) {
      mapNode(child, contentPos + 1 + offset, mdNode, bodyLine, lines)
      return
    }
    const line = bodyLine + (mdNode.position?.start.line ?? 1) - 1
    mapDetails(child, contentPos + 1 + offset, toggle, line, lines)
  })
}

/** A toggle body's blocks, with each nested toggle kept whole as the editor parses it. */
function readDetailsBodyBlocks(markdown: string): { node: RootContent; toggle?: string }[] {
  const blocks: { node: RootContent; toggle?: string }[] = []
  let toggleEnd = 0
  for (const node of parseContainer(markdown).children) {
    const start = node.position?.start.offset ?? 0
    if (start < toggleEnd) {
      continue
    }
    const toggle = node.type === 'html' ? matchDetailsHtmlBlock(markdown, start) : null
    if (toggle && isEditableDetailsHtmlBlock(toggle)) {
      toggleEnd = start + toggle.raw.length
      blocks.push({ node, toggle: toggle.raw })
    } else {
      blocks.push({ node })
    }
  }
  return blocks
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
  // A rule has no text to cite, and the preview leaves it unnumbered too.
  if (node.type.name === 'horizontalRule') {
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
      lines.push({ pos: pos + 1 + childPos, line })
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
