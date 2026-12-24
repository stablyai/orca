import { expect, it } from 'vitest'
import type { TreeSitterGrammarId } from './language-grammar-registry'
import { findAllDefinitionsInText } from './tree-sitter-document-queries'

it.each<[TreeSitterGrammarId, string, [string, string][]]>([
  [
    'java',
    'enum Color { RED, GREEN(BASE); }',
    [
      ['Color', 'enum'],
      ['RED', 'constant'],
      ['GREEN', 'constant']
    ]
  ],
  [
    'csharp',
    'enum Color { Red, Crimson = Red }',
    [
      ['Color', 'enum'],
      ['Red', 'constant'],
      ['Crimson', 'constant']
    ]
  ],
  [
    'php',
    "<?php enum Suit: string { case A = FOO; case B = 'B'; }",
    [
      ['Suit', 'enum'],
      ['A', 'constant'],
      ['B', 'constant']
    ]
  ],
  [
    'rust',
    'enum Color { Red = BASE, Green(i32) }',
    [
      ['Color', 'enum'],
      ['Red', 'constant'],
      ['Green', 'constant']
    ]
  ]
])(
  'lists %s enum members once, without the names in their values',
  async (grammar, source, rows) => {
    const symbols = await findAllDefinitionsInText(grammar, source)
    expect(symbols.map(({ name, kind }) => [name, kind])).toEqual(rows)
  }
)

it('drops enum members before functions at the symbol limit', async () => {
  const functions = Array.from({ length: 501 }, (_, i) => `fn f${i}() {}`)
  const symbols = await findAllDefinitionsInText(
    'rust',
    ['enum Big { Red, Green }', ...functions].join('\n')
  )
  expect(symbols).toHaveLength(500)
  expect(symbols.at(-1)?.name).toBe('f498')
})
