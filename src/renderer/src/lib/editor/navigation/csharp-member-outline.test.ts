import { describe, expect, it } from 'vitest'
import { findAllDefinitionsInText } from './tree-sitter-document-queries'
import { findDefinitionsInText } from './tree-sitter-runtime'

const CSHARP_SOURCE = [
  'public interface IIndexed { int this[int i] { get; } }',
  '',
  'public struct Matrix',
  '{',
  '  public int this[int row, int column] => row;',
  '  public static Matrix operator checked +(Matrix a, Matrix b) => a;',
  '  public static Matrix operator >>(Matrix a, int bits) => a;',
  '  public static bool operator <(Matrix a, Matrix b) => true;',
  '  public static bool operator true(Matrix a) => true;',
  '  public static explicit operator List<int>(Matrix m) => null;',
  '}',
  '',
  'public class Impl : IIndexed',
  '{',
  '  int IIndexed.this[int i] => i;',
  '  public static implicit operator string(Impl value) => "";',
  '}',
  ''
].join('\n')

describe('C# indexers and operator overloads in Go to Symbol', () => {
  it('lists indexers as properties and operator overloads as methods', async () => {
    const symbols = await findAllDefinitionsInText('csharp', CSHARP_SOURCE)
    expect(symbols.map((s) => `${s.name}:${s.kind}`)).toEqual([
      'IIndexed:interface',
      'this:property',
      'Matrix:struct',
      'this:property',
      'operator +:method',
      'operator >>:method',
      'operator <:method',
      'operator true:method',
      'explicit operator List<int>:method',
      'Impl:class',
      'this:property',
      'implicit operator string:method'
    ])
  })

  it('keeps a conversion from becoming a definition of its target type', async () => {
    const source = [
      'public struct Meters {}',
      'public struct Feet',
      '{',
      '  public static implicit operator Meters(Feet value) => default;',
      '}'
    ].join('\n')
    const definitions = await findDefinitionsInText('csharp', source, 'Meters')
    expect(definitions.map(({ line }) => line)).toEqual([1])
  })
})
