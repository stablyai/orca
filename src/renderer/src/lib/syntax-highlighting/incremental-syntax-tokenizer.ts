import type { SyntaxColorScheme } from './syntax-color-scheme'
import type { SyntaxHighlighter, SyntaxHighlightState, SyntaxToken } from './syntax-highlighter'

export type SyntaxLine = {
  start: number
  tokens: readonly SyntaxToken[]
  /** The separator the source has after this line, CRLF included. */
  ending: string
}

export type SyntaxProgress = {
  lines: SyntaxLine[]
  /** `code.slice(highlightedLength)` has not been tokenized yet. */
  highlightedLength: number
  /** A line was skipped, so the lines after it stay plain. */
  degraded: boolean
}

// A batch cannot be interrupted, so it stays near a millisecond of dense code.
const BATCH_LENGTH = 250
const BATCH_LINES = 10

// Copy line runs without final separators; substring tokens from streaming blocks would retain every prior parent document.
function detachedLines(text: string): string {
  return ` ${text.replace(/\r?\n$/, '')}`.slice(1)
}

export type IncrementalSyntaxTokenizer = ((code: string, budgetMs: number) => SyntaxProgress) & {
  dispose: () => void
}

/** Tokenize line batches until budgetMs, resuming after the last completed line and preserving its identity. */
export function createIncrementalSyntaxTokenizer(
  highlight: SyntaxHighlighter,
  theme: SyntaxColorScheme
): IncrementalSyntaxTokenizer {
  let completed = ''
  let state: SyntaxHighlightState | undefined
  let lines: SyntaxLine[] = []
  let degraded = false

  const reset = (): void => {
    state?.dispose()
    completed = ''
    state = undefined
    lines = []
    degraded = false
  }

  const tokenize: IncrementalSyntaxTokenizer = Object.assign(
    (code: string, budgetMs: number): SyntaxProgress => {
      if (!code.startsWith(completed) || state?.isDisposed) {
        reset()
      }
      const deadline = performance.now() + budgetMs
      // Why: markdown ends a fence still being written with a newline, so the last line can grow.
      const lastBreak = code.lastIndexOf('\n', code.length - 2) + 1
      let completedLength = completed.length
      let nextLines: SyntaxLine[] | null = null
      while (completedLength < lastBreak) {
        if (performance.now() >= deadline) {
          if (nextLines !== null) {
            lines = nextLines
            completed = code.slice(0, completedLength)
          }
          return { lines, highlightedLength: completedLength, degraded }
        }
        const from = completedLength
        let end = from
        for (let count = 0; count < BATCH_LINES && end < lastBreak; count += 1) {
          const next = code.indexOf('\n', end) + 1
          if (count > 0 && next - from > BATCH_LENGTH) {
            break
          }
          end = next
        }
        const tokenized = highlight(detachedLines(code.slice(from, end)), theme, state)
        state = tokenized.state
        degraded ||= tokenized.outcome !== 'ok'
        let start = from
        nextLines ??= lines.slice()
        for (const tokens of tokenized.lines) {
          const lineEnd = tokens.reduce((offset, token) => offset + token.content.length, start)
          const ending = code.startsWith('\r\n', lineEnd) ? '\r\n' : '\n'
          nextLines.push({ start, tokens, ending })
          start = lineEnd + ending.length
        }
        completedLength = end
      }
      if (nextLines !== null) {
        lines = nextLines
        completed = code.slice(0, completedLength)
      }
      const last = code.slice(completed.length)
      if (!last) {
        return { lines, highlightedLength: code.length, degraded }
      }
      if (performance.now() >= deadline) {
        return { lines, highlightedLength: completed.length, degraded }
      }
      const text = detachedLines(last)
      const partial = state
        ? highlight(text, theme, state)
        : highlight(text, theme, undefined, { stateless: true })
      return {
        lines: [
          ...lines,
          {
            start: completed.length,
            tokens: partial.lines[0] ?? [],
            ending: last.slice(text.length)
          }
        ],
        highlightedLength: code.length,
        degraded: degraded || partial.outcome !== 'ok'
      }
    },
    { dispose: reset }
  )

  return tokenize
}
