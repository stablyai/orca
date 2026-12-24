import { expect, it } from 'vitest'
import { nestDocumentSymbols, type CachedDocumentSymbol } from './document-symbol-nesting'

type Lines = [start: number, end: number]

function symbol(
  name: string,
  [start, end]: Lines,
  nameLine: number,
  column = 1
): CachedDocumentSymbol {
  return {
    name,
    detail: '',
    kind: 4,
    tags: [],
    outlineOnly: false,
    range: {
      startLineNumber: start,
      startColumn: column,
      endLineNumber: end,
      endColumn: 80 - column
    },
    selectionRange: {
      startLineNumber: nameLine,
      startColumn: column,
      endLineNumber: nameLine,
      endColumn: column + 1
    }
  }
}

function outline(symbols: CachedDocumentSymbol[]): string {
  return symbols.map((s) => (s.children ? `${s.name}(${outline(s.children)})` : s.name)).join(' ')
}

it('keeps every container header reachable by sticky scroll', () => {
  expect(outline(nestDocumentSymbols([symbol('Props', [1, 4], 1), symbol('id', [2, 2], 2)]))).toBe(
    'Props(id)'
  )
  // typedef enum Color { RED } Color;
  expect(
    outline(
      nestDocumentSymbols([
        symbol('Color', [1, 3], 1, 9),
        symbol('RED', [2, 2], 2),
        symbol('ColorAlias', [1, 3], 3)
      ])
    )
  ).toBe('ColorAlias Color(RED)')
  // namespace a { namespace b { namespace c {
  expect(
    outline(
      nestDocumentSymbols([
        symbol('a', [1, 5], 1, 1),
        symbol('b', [1, 5], 1, 15),
        symbol('c', [1, 5], 1, 29),
        symbol('f', [2, 4], 2)
      ])
    )
  ).toBe('a(b(c f))')
})
