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
  /** Frees grammar state for an idle completed block while keeping rendered lines for flash-free edits. */
  releaseState: (renderedCode?: string, rendered?: SyntaxProgress) => void
  dispose: () => void
}

type PreservedRender = {
  code: string
  lines: SyntaxLine[]
  degraded: boolean
}

function matchingPreservedPrefix(
  code: string,
  preserved: PreservedRender | null
): { lines: SyntaxLine[]; length: number; degraded: boolean } | null {
  if (!preserved || preserved.lines.length === 0) {
    return null
  }
  let matchedCount = 0
  let matchedLength = 0
  for (let i = 0; i < preserved.lines.length; i += 1) {
    const line = preserved.lines[i]!
    const nextStart =
      i + 1 < preserved.lines.length ? preserved.lines[i + 1]!.start : preserved.code.length
    if (nextStart > code.length) {
      break
    }
    // A line without a trailing newline only matches when it still ends the document.
    if (line.ending === '' && nextStart !== code.length) {
      break
    }
    if (code.slice(line.start, nextStart) !== preserved.code.slice(line.start, nextStart)) {
      break
    }
    matchedCount = i + 1
    matchedLength = nextStart
  }
  if (matchedCount === 0) {
    return null
  }
  return {
    lines:
      matchedCount === preserved.lines.length
        ? preserved.lines
        : preserved.lines.slice(0, matchedCount),
    length: matchedLength,
    degraded: preserved.degraded
  }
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
  let preserved: PreservedRender | null = null
  let lastRendered: PreservedRender | null = null

  const clearGrammarCursor = (): void => {
    state?.dispose()
    completed = ''
    state = undefined
    lines = []
    degraded = false
  }

  const releaseState = (renderedCode?: string, rendered?: SyntaxProgress): void => {
    if (renderedCode && rendered && rendered.highlightedLength > 0 && rendered.lines.length > 0) {
      preserved = {
        code: renderedCode.slice(0, rendered.highlightedLength),
        lines: rendered.lines,
        degraded: rendered.degraded
      }
    } else if (lastRendered) {
      preserved = lastRendered
    } else if (lines.length > 0) {
      preserved = { code: completed, lines, degraded }
    }
    clearGrammarCursor()
  }

  const dispose = (): void => {
    clearGrammarCursor()
    preserved = null
    lastRendered = null
  }

  const recordRendered = (code: string, progress: SyntaxProgress): SyntaxProgress => {
    if (progress.highlightedLength > 0 && progress.lines.length > 0) {
      lastRendered = {
        code: code.slice(0, progress.highlightedLength),
        lines: progress.lines,
        degraded: progress.degraded
      }
    }
    return progress
  }

  const mergeWithPreserved = (
    code: string,
    builtLines: SyntaxLine[],
    builtLength: number,
    builtDegraded: boolean,
    matched: { lines: SyntaxLine[]; length: number; degraded: boolean } | null
  ): SyntaxProgress => {
    if (!matched || matched.length <= builtLength) {
      return recordRendered(code, {
        lines: builtLines,
        highlightedLength: builtLength,
        degraded: builtDegraded
      })
    }
    const suffix =
      builtLength === 0 ? matched.lines : matched.lines.filter((line) => line.start >= builtLength)
    return recordRendered(code, {
      lines: builtLines.length === 0 ? suffix : [...builtLines, ...suffix],
      highlightedLength: matched.length,
      degraded: builtDegraded || matched.degraded
    })
  }

  const tokenize: IncrementalSyntaxTokenizer = Object.assign(
    (code: string, budgetMs: number): SyntaxProgress => {
      if (!code.startsWith(completed) || state?.isDisposed) {
        if (lastRendered && (!preserved || lastRendered.code.length >= preserved.code.length)) {
          preserved = lastRendered
        } else if (lines.length > 0 && (!preserved || completed.length >= preserved.code.length)) {
          preserved = { code: completed, lines, degraded }
        }
        clearGrammarCursor()
      }
      const matched = matchingPreservedPrefix(code, preserved)
      if (matched && matched.length === code.length) {
        return recordRendered(code, {
          lines: matched.lines,
          highlightedLength: code.length,
          degraded: matched.degraded
        })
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
          return mergeWithPreserved(code, lines, completedLength, degraded, matched)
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
        preserved = null
        return recordRendered(code, { lines, highlightedLength: code.length, degraded })
      }
      if (performance.now() >= deadline) {
        return mergeWithPreserved(code, lines, completed.length, degraded, matched)
      }
      const text = detachedLines(last)
      const partial = state
        ? highlight(text, theme, state)
        : highlight(text, theme, undefined, { stateless: true })
      preserved = null
      return recordRendered(code, {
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
      })
    },
    { releaseState, dispose }
  )

  return tokenize
}
