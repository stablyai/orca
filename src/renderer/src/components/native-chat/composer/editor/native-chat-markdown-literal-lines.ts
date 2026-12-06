import type { Nodes } from 'mdast'

/** The numbers, from 0, of the lines the given nodes cover, a code block's fences included. */
export function linesOf(nodes: readonly Nodes[]): Set<number> {
  const lines = new Set<number>()
  for (const { position } of nodes) {
    for (let line = position!.start.line; line <= position!.end.line; line++) {
      lines.add(line - 1)
    }
  }
  return lines
}

/** HTML that stands as a block, in a quote or list item too, rather than a tag inside a line. */
function htmlBlocks(nodes: readonly Nodes[]): Nodes[] {
  return nodes.flatMap((node) =>
    node.type === 'root' || node.type === 'blockquote' || node.type === 'listItem'
      ? node.children.filter(({ type, position }) => type === 'html' && position)
      : []
  )
}

/** Lines no style or marker may touch: code, rules, definitions and HTML. */
export function literalLines(nodes: readonly Nodes[]): Set<number> {
  return linesOf([
    ...nodes.filter(
      ({ type }) => type === 'code' || type === 'thematicBreak' || type === 'definition'
    ),
    ...htmlBlocks(nodes)
  ])
}

/** Lines a list or heading marker would break: the literal ones, tables, underlined headings, and
 *  the lines a code span runs on to, where the marker would land inside the span. */
export function unmarkableLines(nodes: readonly Nodes[]): Set<number> {
  const setext = nodes.filter(
    ({ type, position }) => type === 'heading' && position!.end.line > position!.start.line
  )
  const lines = new Set([
    ...literalLines(nodes),
    ...linesOf([...nodes.filter(({ type }) => type === 'table'), ...setext])
  ])
  for (const { type, position } of nodes) {
    if (type === 'inlineCode') {
      // Lines count from 1 here and from 0 in the set, so this is the span's second line on.
      for (let line = position!.start.line; line < position!.end.line; line++) {
        lines.add(line)
      }
    }
  }
  return lines
}

/** Code taken out of its span keeps showing its backslashes: one before punctuation would
 *  escape it, so it gets a backslash of its own. Not before a pipe, which in a table cell is the
 *  cell's own escape inside the span too. */
export const keepBackslashes = (code: string): string =>
  code.replace(/\\(?=[!-/:-@[-`{}~])/g, '\\\\')

/** Text put in a code span shows as it did: an escaped character drops its backslash, which the
 *  span would show. Not a pipe's, which a table cell needs inside the span too. */
export const codeText = (text: string): string => text.replace(/\\([!-/:-@[-`{}~])/g, '$1')

/** How many tables, rows and cells there are, which a cut `\|` can break, and with `html` how many
 *  pieces of HTML, which code taken out of its span can turn into. */
export const fixedParts = (nodes: readonly Nodes[], html: boolean): number =>
  nodes.filter(({ type }) => type.startsWith('table') || (html && type === 'html')).length

/** The lines every list, item and quote, and with `paragraphs` every paragraph, starts and ends
 *  on: a heading put on a lazy line ends the item it went on with, and a link across a blank line
 *  joins two paragraphs. */
export const blockLines = (nodes: readonly Nodes[], paragraphs = false): string =>
  nodes
    .flatMap(({ type, position }) =>
      ['list', 'listItem', 'blockquote'].includes(type) || (paragraphs && type === 'paragraph')
        ? [`${type}:${position!.start.line}-${position!.end.line}`]
        : []
    )
    .join()

/** The numbers, from 0, of the lines headings start on. */
export const headingStarts = (nodes: readonly Nodes[]): number[] =>
  nodes.flatMap(({ type, position }) => (type === 'heading' ? [position!.start.line - 1] : []))

export const RULES: readonly Nodes['type'][] = ['thematicBreak']
// A definition, which a new item's lazy text can take in, too, and a table's rows, which a marker
// on some of them can cut off or a line under the table can join.
export const MARKS: readonly Nodes['type'][] = [
  'thematicBreak',
  'heading',
  'definition',
  'table',
  'tableRow'
]

/** The text of every code block, code span and piece of HTML, in order, and of the HTML that stands
 *  as a block: a marker must not move their spaces, split them or make inline HTML a block. With
 *  `marks`, every node of those types too: a rule, which taking a marker off the line above can
 *  make an underline, or a heading, which an empty marker under a paragraph can underline. */
export function literalValues(
  nodes: readonly Nodes[],
  marks: readonly Nodes['type'][] = []
): string {
  const values = (list: readonly Nodes[]) =>
    list.flatMap((node) =>
      marks.includes(node.type)
        ? [node.type]
        : node.type === 'code' || node.type === 'inlineCode' || node.type === 'html'
          ? [`${node.type}:${node.value}`]
          : []
    )
  return JSON.stringify([values(nodes), values(htmlBlocks(nodes))])
}
