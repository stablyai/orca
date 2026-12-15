import { describe, expect, it } from 'vitest'
import { findAllDefinitionsInText } from './tree-sitter-document-queries'

const RUBY_SOURCE = [
  'class Vector',
  '  def initialize(x); end',
  '  def +(other); end',
  '  def [](index); end',
  '  def value=(value); end',
  '  def self.==(other); end',
  '  def self.value=(value); end',
  '  def length; end',
  'end',
  ''
].join('\n')

describe('Ruby operator and setter methods in Go to Symbol', () => {
  it('lists operator and setter definitions as methods', async () => {
    const symbols = await findAllDefinitionsInText('ruby', RUBY_SOURCE)
    expect(symbols.map((s) => `${s.name}:${s.kind}`)).toEqual([
      'Vector:class',
      'initialize:method',
      '+:method',
      '[]:method',
      'value=:method',
      '==:method',
      'value=:method',
      'length:method'
    ])
  })
})
