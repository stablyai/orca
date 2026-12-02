import {
  endsDollarAmount,
  isCitationBracketMath,
  isDisplayMathOpener,
  markdownMathCloser,
  rejectsSingleDollarClose,
  rejectsSingleDollarOpen
} from '../../../../../shared/markdown/markdown-math-rules'
import {
  projectTerminalMath,
  type TerminalMathMatch,
  type TerminalMathRange,
  type TerminalMathViewport
} from './terminal-math-projection'
import {
  readMathItalic,
  readMathSource,
  restoreItalicSubscripts,
  TERMINAL_TABLE_RAILS,
  type ItalicAt,
  type MathBuffer,
  type MathCell
} from './terminal-math-source'
import {
  consumeCodeContext,
  isShellPrompt,
  seedScanContext,
  type ScanContext
} from './terminal-math-code-context'
import { hasMathContinuations, joinTerminalMathContinuations } from './terminal-math-continuations'

export type { TerminalMathMatch, TerminalMathSpan } from './terminal-math-projection'

const VIEWPORT_MARGIN = 16
const MAX_BODY_LENGTH = 4_000

type OpenMath = {
  opener: string
  closer: string
  start: number
  displayMode: boolean
  environment: boolean
  depth: number
}

const DOLLAR_AMOUNT = /[\d.,]+/y
const NUMBERED_ITEM = /\d+[.)、](?:\s|$)/y
const BARE_AMOUNT = /^\d+(?:[.,]\d+)*$/
const ENVIRONMENT_MARKER =
  /\\(?:begin|end)\{(?:equation\*?|align(?:\*|ed)?|gather\*?|[dr]?cases|[pbBvV]?matrix|smallmatrix|split|array)\}/y
const SINGLE_DOLLAR_ATOM = /^(?:\p{L}\p{M}*|\d+(?:\.\d+)?)!?$/u
const SINGLE_DOLLAR_MATH_SIGNAL = /[\\^_{}=+*/<>|()[\]-]/
const DOLLAR_AFTER_CLOSE = /[,.;:!?@#)\]}，。；：！？、）》」』】]/
const DOLLAR_BEFORE_OPEN = /[A-Za-z0-9_$\\)\]}]/
function opensSingleDollar(line: string, index: number): boolean {
  const next = line[index + 1]
  if (
    rejectsSingleDollarOpen(next) ||
    next === '{' ||
    DOLLAR_AFTER_CLOSE.test(next ?? '') ||
    (index > 0 && DOLLAR_BEFORE_OPEN.test(line[index - 1]))
  ) {
    return false
  }
  DOLLAR_AMOUNT.lastIndex = index + 1
  return (
    next < '0' ||
    next > '9' ||
    !DOLLAR_AMOUNT.test(line) ||
    !endsDollarAmount(line[DOLLAR_AMOUNT.lastIndex])
  )
}

function closesSingleDollar(line: string, index: number, tex: string): boolean {
  let next: string | undefined = line[index + 1]
  if (next && next >= '0' && next <= '9') {
    NUMBERED_ITEM.lastIndex = index + 1
    if (!NUMBERED_ITEM.test(line) || BARE_AMOUNT.test(tex)) {
      return false
    }
    next = undefined
  }
  return (
    !rejectsSingleDollarClose(line[index - 1], next) &&
    !/[A-Za-z_@#{]/.test(next ?? '') &&
    !(next === '\\' && /[A-Za-z]/.test(line[index + 2] ?? '') && opensSingleDollar(line, index))
  )
}

function takeDollarPairs(
  line: string,
  offset: number,
  dollars: number[],
  italicAt: ItalicAt
): TerminalMathRange[] {
  const pairs: TerminalMathRange[] = []
  // Pair from the end so an orphan at the start of a hard-wrapped row cannot steal the next opener.
  for (let i = dollars.length - 1; i > 0; i--) {
    const start = dollars[i - 1]
    const end = dollars[i]
    if (end - start - 1 > MAX_BODY_LENGTH || !opensSingleDollar(line, start)) {
      continue
    }
    const body = line.slice(start + 1, end)
    if (!closesSingleDollar(line, end, body)) {
      continue
    }
    const tex = restoreItalicSubscripts(body, offset + start + 1, italicAt)
    if (!SINGLE_DOLLAR_ATOM.test(tex) && !SINGLE_DOLLAR_MATH_SIGNAL.test(tex)) {
      continue
    }
    pairs.push({ start: offset + start, end: offset + end + 1, tex, displayMode: false })
    i--
  }
  dollars.length = 0
  return pairs.toReversed()
}

function openMath(token: string, start: number): OpenMath | undefined {
  const environment = token.startsWith('\\begin{')
  if (!environment && token !== '\\[' && token !== '\\(' && token !== '$$') {
    return
  }
  return {
    opener: token,
    closer: environment ? `\\end${token.slice(6)}` : markdownMathCloser(token),
    start,
    displayMode: isDisplayMathOpener(token),
    environment,
    depth: 1
  }
}

function readMathToken(line: string, index: number): string {
  const char = line[index]
  if (char === '$' || char === '`') {
    let end = index + 1
    while (line[end] === char) {
      end++
    }
    return line.slice(index, end)
  }
  ENVIRONMENT_MARKER.lastIndex = index
  return ENVIRONMENT_MARKER.exec(line)?.[0] ?? line.slice(index, index + 2)
}

function* scanMath(
  source: string,
  context: ScanContext,
  italicAt: ItalicAt,
  eligible?: Set<number>
): Generator<TerminalMathRange> {
  let open: OpenMath | undefined
  let lineOffset = 0
  for (const line of source.split('\n')) {
    const offset = lineOffset
    lineOffset += line.length + 1
    if (consumeCodeContext(line, context, open?.displayMode ?? false) || isShellPrompt(line)) {
      open = undefined
      continue
    }
    if (!open?.displayMode) {
      open = undefined
    }
    eligible?.add(offset)
    const dollars: number[] = []
    let codeTicks = 0
    for (let i = 0; i < line.length;) {
      const char = line[i]
      if (
        !codeTicks &&
        !open?.displayMode &&
        char >= '│' &&
        char <= '┋' &&
        TERMINAL_TABLE_RAILS.includes(char)
      ) {
        yield* takeDollarPairs(line, offset, dollars, italicAt)
        open = undefined
        i++
        continue
      }
      if (char !== '`' && (codeTicks || (char !== '$' && char !== '\\'))) {
        i++
        continue
      }
      const index = i
      const token = readMathToken(line, index)
      i += token.length
      if (char === '`' && !open?.displayMode) {
        if (!codeTicks || codeTicks === token.length) {
          yield* takeDollarPairs(line, offset, dollars, italicAt)
          codeTicks = codeTicks ? 0 : token.length
          open = undefined
        }
        continue
      }
      const start = offset + index
      if (open && token === open.closer) {
        if (--open.depth === 0) {
          const bodyStart = open.start + open.opener.length
          const raw = start - bodyStart <= MAX_BODY_LENGTH ? source.slice(bodyStart, start) : ''
          const body = raw.trim()
          if (body && !isCitationBracketMath(open.opener, body)) {
            const end = offset + i
            const at = bodyStart + raw.indexOf(body)
            const recovered = restoreItalicSubscripts(body, at, italicAt)
            const tex = open.environment
              ? source.slice(open.start, at) + recovered + source.slice(at + body.length, end)
              : recovered
            yield { start: open.start, end, tex, displayMode: open.displayMode }
          }
          open = undefined
        }
      } else if (open?.displayMode) {
        if (open.environment && token === open.opener) {
          open.depth++
        }
      } else if (token === '$' && !open) {
        dollars.push(index)
      } else {
        const candidate = openMath(token, start)
        if (candidate) {
          yield* takeDollarPairs(line, offset, dollars, italicAt)
          open = candidate
        }
      }
    }
    yield* takeDollarPairs(line, offset, dollars, italicAt)
  }
}

export function detectTerminalMath<Cell extends MathCell>(
  buffer: MathBuffer<Cell>,
  viewport: TerminalMathViewport
): TerminalMathMatch[] {
  const { viewportY, rows, cols } = viewport
  const viewportEnd = viewportY + rows
  const start = Math.max(0, viewportY - VIEWPORT_MARGIN)
  const source = readMathSource(
    buffer,
    start,
    Math.min(buffer.length, viewportEnd + VIEWPORT_MARGIN),
    cols
  )
  const eligible = hasMathContinuations(source, cols) ? new Set<number>() : undefined
  const italicAt = readMathItalic(source, buffer)
  const scan = scanMath(source.text, seedScanContext(buffer, start, cols), italicAt, eligible)
  const ranges = eligible
    ? joinTerminalMathContinuations(
        source,
        [...scan],
        eligible,
        cols,
        italicAt,
        (text, readItalic) => scanMath(text, { fence: '' }, readItalic)
      )
    : scan
  return projectTerminalMath(source, ranges, viewport)
}
