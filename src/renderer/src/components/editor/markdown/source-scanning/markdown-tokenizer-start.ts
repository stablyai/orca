import type { MarkdownCodeSpanScanner } from '../../../../../../shared/markdown/markdown-code-span-runs'
import {
  createMarkdownCodeSpanScanner,
  skipMarkdownBacktickRun
} from '../../../../../../shared/markdown/markdown-code-span-scanner'

type MarkdownTokenizerStart = (source: string) => number | void

const startMarkers = new WeakMap<MarkdownTokenizerStart, string>()
const startCursorFactories = new WeakMap<
  MarkdownTokenizerStart,
  (input: string) => MarkdownTokenizerStart
>()

export function registerMarkdownTokenizerStart(marker: string, start: (source: string) => number) {
  startMarkers.set(start, marker)
  return start
}

/** Let a lexer skip suffix searches for markers absent from its entire input. */
export function createMarkdownTokenizerStart(marker: string, lineStart = false) {
  const start = (source: string): number => {
    let position = source.indexOf(marker)
    while (lineStart && position > 0 && !'\n\r\u2028\u2029'.includes(source[position - 1])) {
      position = source.indexOf(marker, position + marker.length)
    }
    return position
  }
  if (lineStart && /[\n\r\u2028\u2029]/.test(marker)) {
    return registerMarkdownTokenizerStart(marker, start)
  }
  startCursorFactories.set(start, () =>
    createMarkdownTokenizerStartSearchCursor(start, 0, lineStart ? marker : undefined)
  )
  return registerMarkdownTokenizerStart(marker, start)
}

export function getMarkdownTokenizerStartMarker(start: (source: string) => number | void) {
  return startMarkers.get(start)
}

/** Bind to one blockTokens call, where Marked passes monotonically shorter suffixes of `input`. */
export function createMarkdownTokenizerStartCursor(
  start: MarkdownTokenizerStart,
  input: string
): MarkdownTokenizerStart {
  return startCursorFactories.get(start)?.(input) ?? start
}

/** Removing a prefix must only remove matches; each match needs at most lookbehindLength preceding units. */
export function registerMarkdownLookbehindTokenizerStart(
  marker: string,
  start: (source: string) => number,
  lookbehindLength: number
) {
  startCursorFactories.set(start, () =>
    createMarkdownTokenizerStartSearchCursor(start, lookbehindLength)
  )
  return registerMarkdownTokenizerStart(marker, start)
}

/** A lookbehind start that also ignores markers in inline code, which only the text before a suffix can show. */
export function registerMarkdownOutsideCodeTokenizerStart(
  marker: string,
  start: (source: string) => number,
  lookbehindLength: number
) {
  startCursorFactories.set(start, (input) => {
    const prose = maskInlineCode(input)
    return createMarkdownTokenizerStartSearchCursor(
      (source) => start(prose.slice(input.length - source.length)),
      lookbehindLength
    )
  })
  return registerMarkdownTokenizerStart(marker, start)
}

/** Blank out code spans without moving anything after them. */
function maskInlineCode(input: string): string {
  const parts: string[] = []
  let codeSpans: MarkdownCodeSpanScanner | undefined
  let textStart = 0
  let index = input.indexOf('`')
  while (index !== -1) {
    codeSpans ??= createMarkdownCodeSpanScanner(input)
    const end = codeSpans.findSpanEnd(index)
    if (end !== null) {
      parts.push(input.slice(textStart, index), '`'.repeat(end - index))
      textStart = end
    }
    index = input.indexOf('`', end ?? skipMarkdownBacktickRun(input, index))
  }
  return parts.join('') + input.slice(textStart)
}

function createMarkdownTokenizerStartSearchCursor(
  start: (source: string) => number,
  lookbehindLength: number,
  suffixStartMarker?: string
): MarkdownTokenizerStart {
  let firstLength: number | undefined
  let nextPosition: number | undefined
  return (source) => {
    firstLength ??= source.length
    const position = firstLength - source.length
    // A suffix can begin at a marker an earlier line-start search skipped.
    if (suffixStartMarker !== undefined && source.startsWith(suffixStartMarker)) {
      return 0
    }
    if (nextPosition === -1) {
      return -1
    }
    if (nextPosition !== undefined && nextPosition >= position + lookbehindLength) {
      return nextPosition - position
    }
    const match = start(source)
    nextPosition = match === -1 ? -1 : position + match
    return match
  }
}
