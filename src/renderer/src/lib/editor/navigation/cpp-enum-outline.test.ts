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

  it('lists enumerators in every preprocessor branch', async () => {
    const source = [
      'enum Mode {',
      '#if FEATURE',
      '  A,',
      '#elif OTHER',
      '  B,',
      '#else',
      '  C,',
      '#endif',
      '#ifdef EXTRA',
      '  D,',
      '#endif',
      '  E',
      '};'
    ].join('\n')
    const symbols = await findAllDefinitionsInText('cpp', source)
    expect(symbols.map((s) => s.name)).toEqual(['Mode', 'A', 'B', 'C', 'D', 'E'])
  })

  it('keeps the fields and function that follow an enum larger than the symbol limit', async () => {
    const members = Array.from({ length: 600 }, (_, index) => `M${index}`).join(', ')
    const symbols = await findAllDefinitionsInText(
      'cpp',
      `enum Big { ${members} };\nstruct Point { int x; int y; };\nvoid target() {}\n`
    )
    expect(symbols).toHaveLength(500)
    expect(symbols.filter((s) => s.kind === 'property').map((s) => s.name)).toEqual(['x', 'y'])
    expect(symbols.at(-1)?.name).toBe('target')
  })
})
