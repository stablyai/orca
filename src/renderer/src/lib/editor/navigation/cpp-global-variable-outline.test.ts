import { describe, expect, it } from 'vitest'
import { findAllDefinitionsInText } from './tree-sitter-document-queries'
import { findDefinitionsInText } from './tree-sitter-runtime'

const HEADER = [
  'int counter = 0;',
  'static constexpr int kLimit = 5;',
  'extern double ratio;',
  'const char* names[] = {"a", "b"};',
  'int first = 1, second = 2;',
  'int& shared = counter;',
  'namespace app {',
  '  int configured = 1;',
  '  void run() {',
  '    int local = 2;',
  '  }',
  '}',
  'extern "C" {',
  '  int legacy = 3;',
  '}',
  ''
].join('\n')

describe('C++ file-scope variables in Go to Symbol', () => {
  it('lists file and namespace variables but not function locals', async () => {
    const symbols = await findAllDefinitionsInText('cpp', HEADER)
    expect(symbols.map((s) => `${s.name}:${s.kind}:${s.outlineOnly}`)).toEqual([
      'counter:variable:true',
      'kLimit:variable:true',
      'ratio:variable:true',
      'names:variable:true',
      'first:variable:true',
      'second:variable:true',
      'shared:variable:true',
      'app:module:false',
      'configured:variable:true',
      'run:function:false',
      'legacy:variable:true'
    ])
    expect(await findDefinitionsInText('cpp', HEADER, 'counter')).toEqual([])
  })

  it('never lets file-scope variables displace functions from the outline', async () => {
    const declarations = Array.from({ length: 600 }, (_, index) => `int g_${index} = ${index};`)
    const source = [...declarations, 'void run() {}', ''].join('\n')
    const symbols = await findAllDefinitionsInText('cpp', source)
    expect(symbols.find((s) => s.name === 'run')?.kind).toBe('function')
    expect(symbols[0]).toMatchObject({ name: 'g_0', kind: 'variable' })
  })
})
