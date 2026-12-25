import { expect, it } from 'vitest'
import { findAllDefinitionsInText } from './tree-sitter-document-queries'
import { findDefinitionsInText } from './tree-sitter-runtime'

it('lists TypeScript dotted namespaces and module declarations in the document outline', async () => {
  const tsSrc = [
    'namespace A.B {',
    '  export function f() {}',
    '}',
    'export namespace C.D {',
    '  export const k = 1',
    '}',
    'module M {}',
    'declare module Foo.Bar {}',
    ''
  ].join('\n')
  const symbols = await findAllDefinitionsInText('typescript', tsSrc)
  expect(symbols.map((s) => `${s.name}:${s.kind}:${s.line}`)).toEqual([
    'B:module:1',
    'f:function:2',
    'D:module:4',
    'k:constant:5',
    'M:module:7',
    'Bar:module:8'
  ])
  expect(symbols.find((s) => s.name === 'B')).toMatchObject({
    line: 1,
    column: 13,
    rangeStartLine: 1,
    rangeEndLine: 3
  })
  expect(await findDefinitionsInText('typescript', tsSrc, 'B')).toEqual([
    { line: 1, column: 13, endLine: 1, endColumn: 14 }
  ])
})
