import type { Token } from '../blocks/mobile-markdown-code-nodes'
import { inlineMathBodies, unclosedMathStart } from '../math/mobile-markdown-math-nodes'

const HIDDEN_MATH = /\uE000(\d+)\uE000/g
const QUOTE_OR_INDENT = /^[ \t>]*/

/** remend changes only the last paragraph, item or row, so a long list or table hides math near its end. */
const HIDDEN_LINES = 64

type OpenFormula = { line: number; suffix: string }

/** Swaps the math in a block's `lines` for placeholders, where the parser found it: `math` gets each
 *  part, and the result says where a formula that is still arriving opens. */
function hideMath(
  lines: string[],
  tokens: readonly Token[],
  math: string[]
): OpenFormula | 'inTable' | null {
  const hide = (part: string): string => part && `\uE000${math.push(part) - 1}\uE000`
  const firstLine = tokens[0]?.map?.[0] ?? 0
  let start = 0
  let end = 0
  let open: OpenFormula | 'inTable' | null = null
  for (const token of tokens) {
    // A table cell has no lines of its own; its row's hold.
    if (token.map) {
      start = token.map[0] - firstLine
      end = token.map[1] - firstLine
    }
    if (end <= lines.length - HIDDEN_LINES) {
      continue
    }
    if (token.type === 'math_block') {
      for (let index = start; index < Math.min(end, lines.length); index += 1) {
        const line = lines[index]!
        const at =
          index === start ? line.indexOf(token.markup) : QUOTE_OR_INDENT.exec(line)![0].length
        lines[index] = line.slice(0, at) + hide(line.slice(at))
      }
      continue
    }
    if (token.type !== 'inline') {
      continue
    }
    const { content } = token
    const unclosed = unclosedMathStart(token)
    const bodies = inlineMathBodies(token, unclosed)
    const inTable = token.map === null
    open = null
    if (unclosed !== -1) {
      const line = start + content.slice(0, unclosed).split('\n').length - 1
      open = inTable ? 'inTable' : { line, suffix: content.slice(unclosed).split('\n', 1)[0]! }
    }
    if (bodies.length === 0) {
      continue
    }
    // The parser has read a cell's `\|` as `|`.
    const authored = (part: string): string => (inTable ? part.replaceAll('|', '\\|') : part)
    let hidden = ''
    let from = 0
    for (const body of bodies) {
      hidden += authored(content.slice(from, body.start))
      hidden += authored(content.slice(body.start, body.end)).split('\n').map(hide).join('\n')
      from = body.end
    }
    const hiddenLines = (hidden + authored(content.slice(from))).split('\n')
    for (const [index, line] of authored(content).split('\n').entries()) {
      const raw = lines[start + index]
      const at = raw?.indexOf(line) ?? -1
      if (raw !== undefined && at !== -1) {
        lines[start + index] = raw.slice(0, at) + hiddenLines[index]! + raw.slice(at + line.length)
      }
    }
  }
  return open
}

/** `close` run on a growing block without its math, which it would read as Markdown: the `[` of
 *  `\([0, 1)\)` as a half-written link. From a formula still arriving on, the text stays as typed. */
export function closeAroundMath(
  text: string,
  tokens: readonly Token[],
  close: (text: string, atEnd: boolean) => string
): string {
  const lines = text.split('\n')
  const math: string[] = []
  const open = hideMath(lines, tokens, math)
  const show = (part: string): string =>
    part.replace(HIDDEN_MATH, (placeholder, index: string) => math[Number(index)] ?? placeholder)
  if (open === 'inTable') {
    return text
  }
  const openAt = open ? (lines[open.line]?.lastIndexOf(open.suffix) ?? -1) : -1
  if (!open || openAt === -1) {
    return show(close(lines.join('\n'), true))
  }
  const before = [...lines.slice(0, open.line), lines[open.line]!.slice(0, openAt)].join('\n')
  const head = before.trimEnd()
  const closed = close(head, false)
  // Only closers are added before the open formula, and none that the text after it already holds.
  const closers = closed.slice(head.length)
  const rest = text.slice(show(head).length)
  return closed.startsWith(head) && closers && !rest.includes(closers) ? show(closed) + rest : text
}
