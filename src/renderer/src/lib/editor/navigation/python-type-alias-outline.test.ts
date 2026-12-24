import { expect, it } from 'vitest'
import { findAllDefinitionsInText } from './tree-sitter-document-queries'
import { findDefinitionsInText } from './tree-sitter-runtime'

it('lists Python 3.12 type aliases in the document outline', async () => {
  const pySrc = [
    'type Point = tuple[float, float]',
    'type Matrix[T] = list[list[T]]',
    'def use(value: Point) -> None:',
    '    pass',
    ''
  ].join('\n')
  const symbols = await findAllDefinitionsInText('python', pySrc)
  expect(symbols.map((s) => `${s.name}:${s.kind}`)).toEqual([
    'Point:type',
    'Matrix:type',
    'use:function'
  ])
  expect(symbols.find((s) => s.name === 'Point')).toMatchObject({
    line: 1,
    column: 6,
    rangeStartLine: 1,
    rangeStartColumn: 1,
    rangeEndLine: 1
  })
  expect(await findDefinitionsInText('python', pySrc, 'Point')).toEqual([
    { line: 1, column: 6, endLine: 1, endColumn: 11 }
  ])
})
