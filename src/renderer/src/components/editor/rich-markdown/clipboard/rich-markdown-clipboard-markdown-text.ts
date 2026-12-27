import type { Editor, JSONContent } from '@tiptap/core'
import { Fragment, Mark, type ResolvedPos, type Slice } from '@tiptap/pm/model'
import { writeAutolinksBare } from '../document/rich-markdown-bare-urls'
import { sourceContexts } from '../document/rich-markdown-source-blocks'
import { getRichMarkdownLeafVisibleText } from '../review/rich-markdown-visible-text-map'
import { rememberRichMarkdownCopy } from './rich-markdown-copied-text'

const PROSE_CONTAINERS = new Set(['detailsContent', 'tableCell', 'tableHeader'])

/** Markdown source of a copied slice, or '' to let ProseMirror join the visible text. */
export function getRichMarkdownSliceSource(
  editor: Editor | null,
  slice: Slice,
  $from: ResolvedPos
): string {
  const context = editor && sourceContexts.get(editor)
  if (!context) {
    return ''
  }
  const { topNodeType, nodes } = editor.schema
  if (isPlainProse(slice.content)) {
    return ''
  }
  let content = slice.content
  const row = content.firstChild
  if (row?.type === nodes.tableRow) {
    // A cell selection holds bare rows; a single cell is copied as its content.
    content =
      content.childCount === 1 && row.childCount === 1
        ? row.child(0).content
        : Fragment.from(nodes.table.create(null, content))
  }
  let source = content
  let sourceDepth = 1
  // Of the blocks around the whole selection, keep only the innermost list, quote or table.
  const sharedDepth = Math.min(slice.openStart, slice.openEnd)
  for (let depth = 1; depth <= sharedDepth && content.childCount === 1; depth += 1) {
    const node = content.child(0)
    content = node.content
    if (PROSE_CONTAINERS.has(node.type.name)) {
      source = content
      sourceDepth = depth + 1
    } else if (node.type.isInGroup('block')) {
      source = Fragment.from(node)
      sourceDepth = depth
    }
  }
  if (content.firstChild?.isInline) {
    const { marks } = content.firstChild
    // One run of text copies exactly as shown, so a path or command gets no markers or escapes.
    if (content.content.every((node) => node.isText && Mark.sameSet(node.marks, marks))) {
      return content.textBetween(0, content.size)
    }
    source = Fragment.from(nodes.paragraph.create(null, content))
  } else {
    source = closeOpenStart(source, sourceDepth, slice.openStart, $from)
  }
  const text = context
    .serialize(topNodeType.create(null, source), true)
    .replace(/^\n+/, '')
    .trimEnd()
  rememberRichMarkdownCopy(
    text,
    slice.content.textBetween(0, slice.content.size, '\n\n', (node) =>
      getRichMarkdownLeafVisibleText(node, 0, null, 0)
    )
  )
  return text
}

/** Paragraphs without formatting have no Markdown to keep. */
function isPlainProse(content: Fragment): boolean {
  if (!content.content.every((block) => block.type.name === 'paragraph')) {
    return false
  }
  const blocks: JSONContent[] = content.toJSON() ?? []
  writeAutolinksBare({ content: blocks })
  return blocks.every(
    (block) =>
      block.content?.every(
        ({ type, marks }) => (type === 'text' || type === 'hardBreak') && !marks?.length
      ) ?? true
  )
}

/** Numbers a cut list from its first selected item, and refills a first child the cut removed. */
function closeOpenStart(
  content: Fragment,
  depth: number,
  openStart: number,
  $from: ResolvedPos
): Fragment {
  const node = content.firstChild
  if (!node || depth > openStart) {
    return content
  }
  const attrs =
    node.type.name === 'orderedList'
      ? { ...node.attrs, start: node.attrs.start + $from.index(depth) }
      : node.attrs
  const children = closeOpenStart(node.content, depth + 1, openStart, $from)
  const missing = node.type.contentMatch.fillBefore(children) ?? Fragment.empty
  return content.replaceChild(0, node.type.create(attrs, missing.append(children), node.marks))
}
