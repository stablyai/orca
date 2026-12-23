import { describe, expect, it } from 'vitest'
import { findAllDefinitionsInText } from './tree-sitter-document-queries'
import { findDefinitionsInText } from './tree-sitter-runtime'

describe('Java annotation type element outline', () => {
  it('lists annotation elements as methods and resolves them as definitions', async () => {
    const source = [
      'public @interface Retry {',
      '  String value();',
      '  int count() default 1;',
      '  String[] tags() default {};',
      '}',
      ''
    ].join('\n')
    const symbols = await findAllDefinitionsInText('java', source)
    expect(symbols.map((s) => `${s.line}:${s.name}:${s.kind}:${s.outlineOnly}`)).toEqual([
      '1:Retry:interface:false',
      '2:value:method:false',
      '3:count:method:false',
      '4:tags:method:false'
    ])
    const defs = await findDefinitionsInText('java', source, 'count')
    expect(defs.map((d) => `${d.line}:${d.column}`)).toEqual(['3:7'])
  })
})
