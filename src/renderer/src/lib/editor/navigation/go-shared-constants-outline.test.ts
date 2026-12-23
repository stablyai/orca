import { describe, expect, it } from 'vitest'
import { findAllDefinitionsInText } from './tree-sitter-document-queries'
import { findDefinitionsInText } from './tree-sitter-runtime'

const SOURCE = [
  'package p',
  'const First, Second = 1, 2',
  'const (',
  '  MinPort, MaxPort Port = 1024, 65535',
  '  Single = 3',
  ')',
  'var Third, Fourth int',
  'func run() {}',
  ''
].join('\n')

describe('Go shared constant declarations in Go to Symbol', () => {
  it('lists every name in a comma-separated const declaration without the type name', async () => {
    const symbols = await findAllDefinitionsInText('go', SOURCE)
    expect(symbols.map((s) => `${s.name}:${s.kind}`)).toEqual([
      'First:constant',
      'Second:constant',
      'MinPort:constant',
      'MaxPort:constant',
      'Single:constant',
      'Third:variable',
      'Fourth:variable',
      'run:function'
    ])
    expect(await findDefinitionsInText('go', SOURCE, 'Second')).toEqual([
      { line: 2, column: 14, endLine: 2, endColumn: 20 }
    ])
  })
})
