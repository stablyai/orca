import { describe, expect, it } from 'vitest'
import { findDocumentHighlightsInText } from './ast-editor-queries'

describe('AST Document Highlight write classification across TS, JS, Python, and Go', () => {
  it('marks TypeScript required and optional parameters as Write', async () => {
    const tsSrc = [
      'function format(count: number, prefix?: string, step = 1) {',
      '  const next = count + step',
      '  return `${prefix ?? ""}${next}`',
      '}',
      ''
    ].join('\n')

    const countHits = await findDocumentHighlightsInText('typescript', tsSrc, 2, 16, 'count')
    expect(countHits.map((h) => [h.line, h.isDeclaration])).toEqual([
      [1, true],
      [2, false]
    ])

    const prefixHits = await findDocumentHighlightsInText('typescript', tsSrc, 3, 13, 'prefix')
    expect(prefixHits.map((h) => [h.line, h.isDeclaration])).toEqual([
      [1, true],
      [3, false]
    ])

    const stepHits = await findDocumentHighlightsInText('typescript', tsSrc, 2, 24, 'step')
    expect(stepHits.map((h) => [h.line, h.isDeclaration])).toEqual([
      [1, true],
      [2, false]
    ])
  })

  it('marks JavaScript formal and default parameters as Write', async () => {
    const jsSrc = [
      'const fallback = 2',
      'function add(base, delta = fallback) {',
      '  return base + delta',
      '}',
      ''
    ].join('\n')

    const baseHits = await findDocumentHighlightsInText('javascript', jsSrc, 3, 10, 'base')
    expect(baseHits.map((h) => [h.line, h.isDeclaration])).toEqual([
      [2, true],
      [3, false]
    ])

    const deltaHits = await findDocumentHighlightsInText('javascript', jsSrc, 3, 17, 'delta')
    expect(deltaHits.map((h) => [h.line, h.isDeclaration])).toEqual([
      [2, true],
      [3, false]
    ])

    const fallbackHits = await findDocumentHighlightsInText('javascript', jsSrc, 2, 28, 'fallback')
    expect(fallbackHits.map((h) => [h.line, h.isDeclaration])).toEqual([
      [1, true],
      [2, false]
    ])
  })

  it('marks Python typed default parameters as Write', async () => {
    const pySrc = [
      'DEFAULT = 5',
      'def scale(limit: int = DEFAULT) -> int:',
      '    return limit * 2',
      ''
    ].join('\n')

    const limitHits = await findDocumentHighlightsInText('python', pySrc, 3, 12, 'limit')
    expect(limitHits.map((h) => [h.line, h.isDeclaration])).toEqual([
      [2, true],
      [3, false]
    ])

    const defaultHits = await findDocumentHighlightsInText('python', pySrc, 2, 25, 'DEFAULT')
    expect(defaultHits.map((h) => [h.line, h.isDeclaration])).toEqual([
      [1, true],
      [2, false]
    ])
  })

  it('marks Go parameters, short var declarations, and LHS assignments as Write', async () => {
    const goSrc = [
      'package main',
      'func compute(start, step int) int {',
      '    total := start + step',
      '    total = total + step',
      '    return total',
      '}',
      ''
    ].join('\n')

    const stepHits = await findDocumentHighlightsInText('go', goSrc, 3, 22, 'step')
    expect(stepHits.map((h) => [h.line, h.isDeclaration])).toEqual([
      [2, true],
      [3, false],
      [4, false]
    ])

    const totalHits = await findDocumentHighlightsInText('go', goSrc, 5, 12, 'total')
    expect(totalHits.map((h) => [h.line, h.isDeclaration])).toEqual([
      [3, true],
      [4, true],
      [4, false],
      [5, false]
    ])
  })

  it('marks rest, variadic, splat, range, and bare arrow parameters as Write', async () => {
    const jsSrc = ['const f = (...args) => args', 'const g = item => item', ''].join('\n')
    const argsHits = await findDocumentHighlightsInText('javascript', jsSrc, 1, 24, 'args')
    expect(argsHits.map((h) => [h.line, h.isDeclaration])).toEqual([
      [1, true],
      [1, false]
    ])
    const itemHits = await findDocumentHighlightsInText('javascript', jsSrc, 2, 19, 'item')
    expect(itemHits.map((h) => [h.line, h.isDeclaration])).toEqual([
      [2, true],
      [2, false]
    ])

    const tsSrc = ['function sum(...nums: number[]) {', '  return nums.length', '}', ''].join('\n')
    const numsHits = await findDocumentHighlightsInText('typescript', tsSrc, 2, 10, 'nums')
    expect(numsHits.map((h) => [h.line, h.isDeclaration])).toEqual([
      [1, true],
      [2, false]
    ])

    const pySrc = [
      'DEFAULT = 5',
      'def run(limit=DEFAULT, *args, **kw):',
      '    return limit, args, kw',
      ''
    ].join('\n')
    const limitHits = await findDocumentHighlightsInText('python', pySrc, 3, 12, 'limit')
    expect(limitHits.map((h) => [h.line, h.isDeclaration])).toEqual([
      [2, true],
      [3, false]
    ])
    const pyDefaultHits = await findDocumentHighlightsInText('python', pySrc, 2, 15, 'DEFAULT')
    expect(pyDefaultHits.map((h) => [h.line, h.isDeclaration])).toEqual([
      [1, true],
      [2, false]
    ])
    const pyArgsHits = await findDocumentHighlightsInText('python', pySrc, 3, 19, 'args')
    expect(pyArgsHits.map((h) => [h.line, h.isDeclaration])).toEqual([
      [2, true],
      [3, false]
    ])
    const kwHits = await findDocumentHighlightsInText('python', pySrc, 3, 25, 'kw')
    expect(kwHits.map((h) => [h.line, h.isDeclaration])).toEqual([
      [2, true],
      [3, false]
    ])

    const goSrc = [
      'package main',
      'func join(xs ...string) {',
      '    for i, x := range xs {',
      '        _ = i + len(x)',
      '    }',
      '}',
      ''
    ].join('\n')
    const xsHits = await findDocumentHighlightsInText('go', goSrc, 3, 23, 'xs')
    expect(xsHits.map((h) => [h.line, h.isDeclaration])).toEqual([
      [2, true],
      [3, false]
    ])
    const iHits = await findDocumentHighlightsInText('go', goSrc, 4, 13, 'i')
    expect(iHits.map((h) => [h.line, h.isDeclaration])).toEqual([
      [3, true],
      [4, false]
    ])
  })
})
