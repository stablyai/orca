import { describe, expect, it } from 'vitest'
import { findAllDefinitionsInText } from './tree-sitter-document-queries'
import { findDefinitionsInText } from './tree-sitter-runtime'

const AMBIENT_SOURCE = [
  'declare const __DEV__: boolean',
  'export declare const EXPORTED_FLAG: string',
  'declare let counter: number',
  'declare var legacy: string',
  'declare function ambientHelper(): void',
  'declare global {',
  '  const gx: number',
  '  function gy(): void',
  '  export function gExp(): void',
  '}',
  'declare module "pkg" {',
  '  export const pkgConst: number',
  '  const localConst: number',
  '  export function pkgFn(): void',
  '  function localFn(): void',
  '  namespace Inner {',
  '    function innerFn(): void',
  '  }',
  '}',
  'declare namespace NS {',
  '  function nsFn(): void',
  '  export function nsExp(): void',
  '}',
  ''
].join('\n')

const OVERLOAD_SOURCE = [
  'function over(a: string): void',
  'function over(a: number): void',
  'function over(a: unknown) {}',
  'export function exported(a: string): void',
  'export function exported(a: unknown) {}',
  'export namespace Util {',
  '  export function parse(a: string): string',
  '  export function parse(a: number): string',
  '  export function parse(a: unknown): string {',
  '    return String(a)',
  '  }',
  '}',
  'function outer() {',
  '  function inner(a: string): void',
  '  function inner(a: unknown) {}',
  '}',
  ''
].join('\n')

describe('TypeScript ambient declarations in Go to Symbol', () => {
  it('lists ambient globals and module declarations in the document outline', async () => {
    expect(
      (await findAllDefinitionsInText('typescript', AMBIENT_SOURCE)).map(
        (s) => `${s.name}:${s.kind}`
      )
    ).toEqual([
      '__DEV__:constant',
      'EXPORTED_FLAG:constant',
      'counter:variable',
      'legacy:variable',
      'ambientHelper:function',
      'gx:constant',
      'gy:function',
      'gExp:function',
      'pkgConst:constant',
      'localConst:constant',
      'pkgFn:function',
      'localFn:function',
      'Inner:module',
      'innerFn:function',
      'NS:module',
      'nsFn:function',
      'nsExp:function'
    ])
    expect(await findDefinitionsInText('typescript', AMBIENT_SOURCE, 'pkgFn')).toEqual([
      { line: 14, column: 19, endLine: 14, endColumn: 24 }
    ])
    expect(await findDefinitionsInText('typescript', AMBIENT_SOURCE, 'localFn')).toEqual([
      { line: 15, column: 12, endLine: 15, endColumn: 19 }
    ])
    expect(await findDefinitionsInText('typescript', AMBIENT_SOURCE, 'innerFn')).toEqual([
      { line: 17, column: 14, endLine: 17, endColumn: 21 }
    ])
  })

  it('lists implemented overload sets once and resolves them to the implementation', async () => {
    expect(
      (await findAllDefinitionsInText('typescript', OVERLOAD_SOURCE)).map(
        (s) => `${s.name}:${s.kind}`
      )
    ).toEqual([
      'over:function',
      'exported:function',
      'Util:module',
      'parse:function',
      'outer:function',
      'inner:function'
    ])
    expect(await findDefinitionsInText('typescript', OVERLOAD_SOURCE, 'parse')).toEqual([
      { line: 9, column: 19, endLine: 9, endColumn: 24 }
    ])
    expect(await findDefinitionsInText('typescript', OVERLOAD_SOURCE, 'inner')).toEqual([
      { line: 15, column: 12, endLine: 15, endColumn: 17 }
    ])
  })
})
