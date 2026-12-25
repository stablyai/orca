import { describe, expect, it } from 'vitest'
import { findAllDefinitionsInText } from './tree-sitter-document-queries'

describe('TypeScript enum outline members', () => {
  it('lists shorthand and initialized enum members as constants at their own line', async () => {
    const source = [
      'export enum Color {',
      '  Red,',
      '  Green = 2,',
      "  Blue = 'b'",
      '}',
      'const enum Flags { A = 1, B }',
      ''
    ].join('\n')
    const symbols = await findAllDefinitionsInText('typescript', source)
    expect(
      symbols.map(
        (s) =>
          `${s.line}:${s.rangeStartLine}-${s.rangeEndLine}:${s.name}:${s.kind}:${s.outlineOnly}`
      )
    ).toEqual([
      '1:1-5:Color:enum:false',
      '2:2-2:Red:constant:true',
      '3:3-3:Green:constant:true',
      '4:4-4:Blue:constant:true',
      '6:6-6:Flags:enum:false',
      '6:6-6:A:constant:true',
      '6:6-6:B:constant:true'
    ])
  })

  it('keeps functions listed after an enum larger than the symbol limit', async () => {
    const members = Array.from({ length: 600 }, (_, index) => `  M${index},`)
    const source = ['enum Big {', ...members, '}', 'function after() {}', ''].join('\n')
    const symbols = await findAllDefinitionsInText('typescript', source)
    expect(symbols).toHaveLength(500)
    expect(symbols.at(-1)?.name).toBe('after')
  })
})
