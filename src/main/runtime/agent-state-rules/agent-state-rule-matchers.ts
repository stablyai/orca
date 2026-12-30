import type { ScreenCondition, TextTest } from './agent-state-rules-schema'

export type TextMatcher = (text: string) => boolean

export type TextTerm = Extract<TextTest, { regex: string } | { contains: string }>

function compileTerm(term: TextTerm): TextMatcher {
  if ('contains' in term) {
    return (text) => text.includes(term.contains)
  }
  const pattern = new RegExp(term.regex, term.ignoreCase ? 'i' : '')
  return (text) => pattern.test(text)
}

export function compileTextTest(test: TextTest): TextMatcher {
  if ('regex' in test || 'contains' in test) {
    return compileTerm(test)
  }
  const all = (test.all ?? []).map(compileTerm)
  const any = (test.any ?? []).map(compileTerm)
  const none = (test.none ?? []).map(compileTerm)
  return (text) =>
    all.every((matches) => matches(text)) &&
    (any.length === 0 || any.some((matches) => matches(text))) &&
    !none.some((matches) => matches(text))
}

export type ScreenMatcher = (screenLines: readonly string[]) => boolean

export function compileScreenCondition(screen: ScreenCondition): ScreenMatcher {
  if (!screen.rows) {
    return () => true
  }
  const findRow = compileScreenRowFinder(screen.rows, screen)
  return (screenLines) => findRow(screenLines) !== null
}

function namesText(test: TextTest): boolean {
  return 'regex' in test || 'contains' in test || Boolean(test.all?.length || test.any?.length)
}

/** The top row the condition recognizes by its text; rows it only rules text out of are not part of it. */
export function compileScreenRowFinder(
  screenRows: NonNullable<ScreenCondition['rows']>,
  screen: Pick<ScreenCondition, 'endsWithinBottom' | 'noneAbove'>
): (screenLines: readonly string[]) => number | null {
  const rows = screenRows.map((row) => {
    const test = 'optional' in row ? row.optional : row
    return {
      matches: compileTextTest(test),
      optional: 'optional' in row,
      namesText: namesText(test)
    }
  })
  const endsWithinBottom = screen.endsWithinBottom ?? 1
  const noneAbove = screen.noneAbove ? compileTextTest(screen.noneAbove) : null
  const lastRow = rows.at(-1)
  const rowsUpward = rows.slice(0, -1).toReversed()
  return (screenLines) => {
    const lines = screenLines.map((line) => line.trim())
    let end = lines.length - 1
    const lowestEnd = Math.max(0, lines.length - endsWithinBottom)
    while (end >= lowestEnd && !lastRow?.matches(lines[end])) {
      end -= 1
    }
    if (end < lowestEnd) {
      return null
    }
    let cursor = end - 1
    let top = end
    for (const row of rowsUpward) {
      if (row.matches(lines[cursor] ?? '')) {
        top = row.namesText ? cursor : top
        cursor -= 1
      } else if (!row.optional) {
        return null
      }
    }
    return noneAbove !== null && lines.slice(0, Math.max(0, cursor + 1)).some(noneAbove)
      ? null
      : Math.max(0, top)
  }
}
