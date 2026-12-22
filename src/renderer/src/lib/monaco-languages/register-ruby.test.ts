import { getWordAtText } from 'monaco-editor/esm/vs/editor/common/core/wordHelper.js'
import { expect, it } from 'vitest'
import { findDocumentHighlightsInText } from '../editor/navigation/ast-editor-queries'
import { findDefinitionsInText } from '../editor/navigation/tree-sitter-runtime'
import { RUBY_WORD_PATTERN } from './register-ruby'

it('keeps Ruby methods that end in ? or ! apart from the same name without it', async () => {
  const lines = [
    'class User',
    '  def save = store',
    '  def save! = valid? && store!',
    '  def valid? = true',
    '  def sync(user) = user.save! || user.save!=save',
    'end'
  ]
  const source = lines.join('\n')
  const navigateFrom = async (line: number, column: number) => {
    const word = getWordAtText(column, RUBY_WORD_PATTERN, lines[line - 1], 0)?.word ?? ''
    const definitions = await findDefinitionsInText('ruby', source, word)
    const uses = await findDocumentHighlightsInText('ruby', source, line, column, word)
    return {
      word,
      definitions: definitions.map((site) => site.line),
      uses: uses.map((site) => `${site.line}:${site.column}`)
    }
  }

  expect(await navigateFrom(5, 27)).toEqual({
    word: 'save!',
    definitions: [3],
    uses: ['3:7', '5:25']
  })
  expect(await navigateFrom(5, 40)).toEqual({
    word: 'save',
    definitions: [2],
    uses: ['2:7', '5:39', '5:45']
  })
  expect(await navigateFrom(3, 17)).toEqual({
    word: 'valid?',
    definitions: [4],
    uses: ['3:15', '4:7']
  })
})
