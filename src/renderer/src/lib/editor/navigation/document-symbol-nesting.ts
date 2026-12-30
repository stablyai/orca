import type * as Monaco from 'monaco-editor'

export type CachedDocumentSymbol = Monaco.languages.DocumentSymbol & {
  outlineOnly: boolean
  children?: CachedDocumentSymbol[]
}

export function flattenDocumentSymbols(symbols: CachedDocumentSymbol[]): CachedDocumentSymbol[] {
  return symbols.flatMap((symbol) => [
    symbol,
    ...(symbol.children ? flattenDocumentSymbols(symbol.children) : [])
  ])
}

/** The `#name` members in the innermost symbol around the cursor that holds one. Expects the order of `flattenDocumentSymbols`. */
export function findReachablePrivateMembers(
  symbols: CachedDocumentSymbol[],
  privateName: string,
  { lineNumber, column }: Monaco.IPosition
): CachedDocumentSymbol[] {
  const cursor: Monaco.IRange = {
    startLineNumber: lineNumber,
    startColumn: column,
    endLineNumber: lineNumber,
    endColumn: column
  }
  const members = symbols
    .filter((symbol) => symbol.name === privateName)
    .map((symbol) => ({
      symbol,
      // An unnamed class has no symbol of its own, so its members may have no holder (-1).
      holder: symbols.findLastIndex((outer) => rangeContains(outer.range, symbol.range))
    }))
    .filter(({ holder }) => holder === -1 || rangeContains(symbols[holder].range, cursor))
  const innermost = Math.max(...members.map(({ holder }) => holder))
  return members.filter(({ holder }) => holder === innermost).map(({ symbol }) => symbol)
}

/** Nests symbols by strict range containment so sticky scroll pins container headers. */
export function nestDocumentSymbols(symbols: CachedDocumentSymbol[]): CachedDocumentSymbol[] {
  const roots: CachedDocumentSymbol[] = []
  const stack: CachedDocumentSymbol[] = []
  // The input is in name order, but a C typedef's name follows its body.
  for (const symbol of symbols.toSorted(compareContainerFirst)) {
    while (stack.length > 0 && !canContain(stack.at(-1)!, symbol)) {
      stack.pop()
    }
    const parent = stack.at(-1)
    if (parent) {
      ;(parent.children ??= []).push(symbol)
    } else {
      roots.push(symbol)
    }
    // Monaco's sticky scroll looks through only one container that shares its parent's line.
    if (!stack.slice(-2, -1).some((outer) => nameLine(outer) === nameLine(symbol))) {
      stack.push(symbol)
    }
  }
  return roots
}

function compareContainerFirst(
  { range: a }: CachedDocumentSymbol,
  { range: b }: CachedDocumentSymbol
): number {
  return (
    a.startLineNumber - b.startLineNumber ||
    a.startColumn - b.startColumn ||
    b.endLineNumber - a.endLineNumber ||
    b.endColumn - a.endColumn
  )
}

function nameLine(symbol: CachedDocumentSymbol): number {
  return symbol.selectionRange.startLineNumber
}

/** A C typedef or field named after its body would hide that body's header from sticky scroll. */
function canContain(outer: CachedDocumentSymbol, inner: CachedDocumentSymbol): boolean {
  return nameLine(outer) <= nameLine(inner) && rangeContains(outer.range, inner.range)
}

function rangeContains(outer: Monaco.IRange, inner: Monaco.IRange): boolean {
  const startsBefore =
    outer.startLineNumber < inner.startLineNumber ||
    (outer.startLineNumber === inner.startLineNumber && outer.startColumn <= inner.startColumn)
  const endsAfter =
    outer.endLineNumber > inner.endLineNumber ||
    (outer.endLineNumber === inner.endLineNumber && outer.endColumn >= inner.endColumn)
  return startsBefore && endsAfter && !sameRange(outer, inner)
}

function sameRange(a: Monaco.IRange, b: Monaco.IRange): boolean {
  return (
    a.startLineNumber === b.startLineNumber &&
    a.startColumn === b.startColumn &&
    a.endLineNumber === b.endLineNumber &&
    a.endColumn === b.endColumn
  )
}
