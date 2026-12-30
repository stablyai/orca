import type { Nodes } from 'mdast'
import { edit, type MarkdownFormatEdit } from './native-chat-markdown-line-prefix'

/** The styles a selection can lose whole, by the node the parser reads for each. */
export type UnwrapCommand = 'bold' | 'italic' | 'strike'

const NODE_TYPES: Record<UnwrapCommand, Nodes['type']> = {
  bold: 'strong',
  italic: 'emphasis',
  strike: 'delete'
}

type Range = [from: number, to: number]

const at = ({ position }: Nodes): Range => [position!.start.offset!, position!.end.offset!]

/** The style's outermost runs the selection touches, in text order. */
function outermostRuns(
  nodes: readonly Nodes[],
  command: UnwrapCommand,
  start: number,
  end: number
): Nodes[] {
  const touching = nodes.filter((node) => {
    const [from, to] = at(node)
    return node.type === NODE_TYPES[command] && from < end && to > start
  })
  return touching
    .filter((node) => {
      const [from, to] = at(node)
      return !touching.some((other) => other !== node && at(other)[0] <= from && at(other)[1] >= to)
    })
    .toSorted((a, b) => at(a)[0] - at(b)[0])
}

/** The style's outermost runs the selection touches, when they hold all of its text: each run
 *  loses its markers, whichever character they use. Null when some text is not in the style, or
 *  a run reaches past the selection and its markers. */
export function unwrapStyled(
  text: string,
  start: number,
  end: number,
  command: UnwrapCommand,
  nodes: readonly Nodes[]
): MarkdownFormatEdit | null {
  const runs = outermostRuns(nodes, command, start, end)
  if (runs.length === 0) {
    return null
  }
  // `**` or `__` for bold, one character for italic, and a strikethrough's own run of tildes.
  const sizes = runs.map((node) =>
    command === 'bold'
      ? 2
      : command === 'italic'
        ? 1
        : /^~+/.exec(text.slice(at(node)[0]))![0].length
  )
  const beyond = runs.some(
    (node, index) => at(node)[0] < start - sizes[index] || at(node)[1] > end + sizes[index]
  )
  const inRun = (from: number, to: number): boolean =>
    runs.some((node) => at(node)[0] <= from && at(node)[1] >= to)
  const uncovered = nodes.some((node) => {
    if (!('value' in node) || node.type === 'html') {
      return false
    }
    const [from, to] = at(node)
    const shown = text.slice(Math.max(from, start), Math.min(to, end))
    return from < end && to > start && shown.trim() !== '' && !inRun(from, to)
  })
  if (beyond || uncovered) {
    return null
  }
  const first = Math.min(start, at(runs[0])[0])
  const last = Math.max(end, at(runs.at(-1)!)[1])
  let insert = ''
  let copied = first
  for (const [index, node] of runs.entries()) {
    const [from, to] = at(node)
    insert += text.slice(copied, from) + text.slice(from + sizes[index], to - sizes[index])
    copied = to
  }
  insert += text.slice(copied, last)
  return edit(first, last, insert, first, first + insert.length)
}
