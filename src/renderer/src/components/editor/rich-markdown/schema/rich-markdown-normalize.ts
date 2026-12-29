import type { Editor } from '@tiptap/core'
import { Fragment, type Node as PmNode } from '@tiptap/pm/model'

type NormalizeOptions = {
  splitSoftBreakParagraphs: boolean
}

export function normalizeEmptyListItems(editor: Editor): void {
  normalizeRichMarkdownDocument(editor, { splitSoftBreakParagraphs: false })
}

export function normalizeSoftBreaks(editor: Editor): void {
  normalizeRichMarkdownDocument(editor, { splitSoftBreakParagraphs: true })
}

/** The document as `normalizeSoftBreaks` leaves it in an editor, built in one pass. */
export function splitSoftBreakParagraphs(node: PmNode): PmNode {
  return normalizedCopy(node, { splitSoftBreakParagraphs: true })
}

/** The document as `normalizeEmptyListItems` leaves it in an editor. */
export function fillEmptyListItems(node: PmNode): PmNode {
  return normalizedCopy(node, { splitSoftBreakParagraphs: false })
}

function normalizedCopy(node: PmNode, options: NormalizeOptions): PmNode {
  const children = node.children.flatMap(
    (child) =>
      normalizedNodes(child, options) ?? [
        child.isTextblock ? child : normalizedCopy(child, options)
      ]
  )
  return children.some((child, index) => child !== node.children[index])
    ? node.copy(Fragment.from(children))
    : node
}

function normalizeRichMarkdownDocument(editor: Editor, options: NormalizeOptions): void {
  // Use view.state for both traversal and transaction; editor.state can lag after setContent until React rerenders.
  const { tr } = editor.view.state

  // Traverse nested containers too; top-level iteration misses blockquotes and table cells.
  const replacements: { from: number; to: number; nodes: PmNode[] }[] = []
  tr.doc.descendants((node, pos) => {
    const nodes = normalizedNodes(node, options)
    if (nodes) {
      replacements.push({ from: pos, to: pos + node.nodeSize, nodes })
    }
    return !nodes && !node.isTextblock
  })

  // Apply replacements in reverse document order to preserve positions.
  for (const { from, to, nodes } of replacements.toReversed()) {
    tr.replaceWith(from, to, nodes)
  }
  if (tr.docChanged) {
    // Structural load normalization must not become a user undo step.
    editor.view.dispatch(tr.setMeta('addToHistory', false))
  }
}

/** What replaces `node`, or null when it stays and only its children may change. */
function normalizedNodes(node: PmNode, options: NormalizeOptions): PmNode[] | null {
  const { schema } = node.type
  const paragraphType = schema.nodes.paragraph
  if (!paragraphType) {
    return null
  }
  if (node.type.name === 'listItem' && node.childCount === 0) {
    // marked can emit paragraph-less empty list items before headings, leaving no editable caret target.
    return [node.type.create(node.attrs, paragraphType.create(), node.marks)]
  }
  // Document-editor prose reflows soft breaks through CSS, preserving clean diffs.
  if (
    node.type !== paragraphType ||
    !options.splitSoftBreakParagraphs ||
    !node.textContent.includes('\n')
  ) {
    return null
  }

  const lines: Fragment[] = []
  let currentNodes: PmNode[] = []

  node.content.forEach((child) => {
    if (!child.isText || !child.text?.includes('\n')) {
      currentNodes.push(child)
      return
    }

    const text = child.text!
    let segmentStart = 0
    for (let index = 0; index <= text.length; index += 1) {
      if (index < text.length && text.charCodeAt(index) !== 10) {
        continue
      }
      if (index > segmentStart) {
        currentNodes.push(schema.text(text.slice(segmentStart, index), child.marks))
      }
      if (index < text.length) {
        // Scan soft-break boundaries directly to avoid split-array allocations in large pasted paragraphs.
        lines.push(Fragment.from(currentNodes))
        currentNodes = []
        segmentStart = index + 1
      }
    }
  })

  lines.push(Fragment.from(currentNodes))
  return lines.length > 1 ? lines.map((content) => paragraphType.create(null, content)) : null
}
