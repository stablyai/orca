import type { Token } from '../blocks/mobile-markdown-code-nodes'
import { unclosedMathStart } from '../math/mobile-markdown-math-nodes'

const HIDDEN = '\uE000'
const HIDDEN_MATH = /\uE000(\d+)\uE000/g

/** `text` with every formula the parser found in it as a placeholder, and the text each stands for. */
function hideMath(text: string, tokens: readonly Token[]): { text: string; formulas: string[] } {
  const formulas: string[] = []
  let shown = ''
  let from = 0
  const hide = (token: Token): void => {
    let before = token.markup
    // Line by line: a quote's markers and a list's indent sit between a formula's lines.
    for (const line of token.content.split('\n')) {
      const at = text.indexOf(before + line, from)
      if (at !== -1 && line) {
        shown += `${text.slice(from, at)}${before}${HIDDEN}${formulas.length}${HIDDEN}`
        formulas.push(line)
        from = at + before.length + line.length
      }
      before = ''
    }
  }
  for (const token of tokens) {
    if (token.type === 'math_block') {
      hide(token)
    }
    for (const child of token.children ?? []) {
      if (child.type === 'math_inline') {
        hide(child)
      }
    }
  }
  return { text: shown + text.slice(from), formulas }
}

/** `close` run on a growing block's text without its math, which it would read as Markdown: the `[`
 *  of `\([0, 1)\)` as a half-written link. The parser says where the math is, so code and prices are
 *  not mistaken for it. From a formula still arriving on, the text stays as typed. */
export function closeAroundMath(
  text: string,
  tokens: readonly Token[],
  close: (text: string, atEnd: boolean) => string
): string {
  const last = tokens.findLast((token) => token.type === 'inline')
  const start = last ? unclosedMathStart(last) : -1
  const openLine = start === -1 ? '' : last!.content.slice(start).split('\n', 1)[0]!
  const openAt = openLine ? text.lastIndexOf(openLine) : -1
  const head = openAt === -1 ? text : text.slice(0, openAt).trimEnd()
  const hidden = hideMath(head, tokens)
  const closed = close(hidden.text, openAt === -1).replace(
    HIDDEN_MATH,
    (placeholder, index: string) => hidden.formulas[Number(index)] ?? placeholder
  )
  if (openAt === -1) {
    return closed
  }
  // Only closers are added before the open formula, and none that the text after it already holds.
  const rest = text.slice(head.length)
  const closers = closed.slice(head.length)
  return closed.startsWith(head) && closers && !rest.includes(closers) ? closed + rest : text
}
