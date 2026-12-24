import { describe, expect, it } from 'vitest'
import { findAllDefinitionsInText } from './tree-sitter-document-queries'

const STRUCT_SOURCE = [
  'package p',
  '',
  'type Base struct { ID string }',
  '',
  'type Server struct {',
  '\tBase',
  '\t*Logger',
  '\tpkg.Client',
  '\tBase[T]',
  '\t*Gen[U]',
  '\tpkg.Gen[T]',
  '\t*pkg.Gen[T]',
  '\tAddr string',
  '}',
  ''
].join('\n')

describe('Go embedded struct fields in Go to Symbol', () => {
  it('lists embedded fields alongside named fields without listing field types', async () => {
    const symbols = await findAllDefinitionsInText('go', STRUCT_SOURCE)
    expect(symbols.map((s) => `${s.name}:${s.kind}:${s.outlineOnly}`)).toEqual([
      'Base:struct:false',
      'ID:property:true',
      'Server:struct:false',
      'Base:property:true',
      'Logger:property:true',
      'Client:property:true',
      'Base:property:true',
      'Gen:property:true',
      'Gen:property:true',
      'Gen:property:true',
      'Addr:property:true'
    ])
  })
})
