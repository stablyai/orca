import { describe, expect, it } from 'vitest'
import { findAllDefinitionsInText } from './tree-sitter-document-queries'
import { findDefinitionsInText } from './tree-sitter-runtime'

const SOURCE = [
  'export function greet(name: string): string;',
  'export function greet(name: number): string;',
  'export function greet(name: any): string { return String(name) }',
  'class Formatter {',
  '  format(value: string): string;',
  '  format(value: any): string;',
  '  format(value: any): string { return String(value) }',
  '  constructor(seed: string);',
  '  constructor(seed: any) {}',
  '}',
  'function pick(value: string): void;',
  'function pick(value: number): void;',
  'function pick(value: any): void {}',
  ''
].join('\n')

describe('TypeScript overload signatures in Go to Symbol', () => {
  it('lists function and class method overload signatures alongside implementations', async () => {
    const symbols = await findAllDefinitionsInText('typescript', SOURCE)
    expect(symbols.map((s) => `${s.name}:${s.kind}:${s.line}`)).toEqual([
      'greet:function:1',
      'greet:function:2',
      'greet:function:3',
      'Formatter:class:4',
      'format:method:5',
      'format:method:6',
      'format:method:7',
      'constructor:method:8',
      'constructor:method:9',
      'pick:function:11',
      'pick:function:12',
      'pick:function:13'
    ])
    const definitions = await findDefinitionsInText('typescript', SOURCE, 'greet')
    expect(definitions.map((d) => d.line)).toEqual([1, 2, 3])
  })
})
