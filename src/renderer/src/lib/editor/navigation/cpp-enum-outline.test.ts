import { describe, expect, it } from 'vitest'
import { findAllDefinitionsInText } from './tree-sitter-document-queries'

const SOURCE = ['enum class Color { Red, Green = 2 };', 'enum Mode { Fast, Slow };', ''].join('\n')

describe('C++ enum members in Go to Symbol', () => {
  it('lists scoped and unscoped enum enumerators as constants without turning them into definition targets', async () => {
    const symbols = await findAllDefinitionsInText('cpp', SOURCE)
    expect(symbols.map((s) => `${s.name}:${s.kind}:${s.outlineOnly}`)).toEqual([
      'Color:enum:false',
      'Red:constant:true',
      'Green:constant:true',
      'Mode:enum:false',
      'Fast:constant:true',
      'Slow:constant:true'
    ])
  })
})
