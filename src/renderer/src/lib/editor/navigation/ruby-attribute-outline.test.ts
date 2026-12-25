import { expect, it } from 'vitest'
import { findAllDefinitionsInText } from './tree-sitter-document-queries'
import { findDefinitionsInText } from './tree-sitter-runtime'

it('lists Ruby attr_reader/attr_writer/attr_accessor attributes as outline-only properties', async () => {
  const rbSrc = [
    'class User',
    '  attr_reader :id, :email',
    '  attr_accessor :name',
    '  attr_writer(:token)',
    '  include :comparable',
    '  validates :email, presence: true',
    '  def email_domain',
    '  end',
    'end',
    ''
  ].join('\n')
  const symbols = await findAllDefinitionsInText('ruby', rbSrc)
  expect(symbols.map((s) => `${s.name}:${s.kind}:${s.line}`)).toEqual([
    'User:class:1',
    'id:property:2',
    'email:property:2',
    'name:property:3',
    'token:property:4',
    'email_domain:method:7'
  ])
  expect(symbols[1]).toMatchObject({
    column: 16,
    endColumn: 18,
    outlineOnly: true,
    rangeStartLine: 2,
    rangeStartColumn: 3,
    rangeEndColumn: 26
  })
  expect(await findDefinitionsInText('ruby', rbSrc, 'email')).toEqual([])
})
