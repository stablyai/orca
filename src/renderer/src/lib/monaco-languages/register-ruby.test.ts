import type * as Monaco from 'monaco-editor'
import { getWordAtText } from 'monaco-editor/esm/vs/editor/common/core/wordHelper.js'
import { compile } from 'monaco-editor/esm/vs/editor/standalone/common/monarch/monarchCompile.js'
import { MonarchTokenizer } from 'monaco-editor/esm/vs/editor/standalone/common/monarch/monarchLexer.js'
import { expect, it } from 'vitest'
import { findDocumentHighlightsInText } from '../editor/navigation/ast-editor-queries'
import { findDefinitionsInText } from '../editor/navigation/tree-sitter-runtime'
import { registerRubyLanguage, RUBY_WORD_PATTERN } from './register-ruby'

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

// A slash or brace read wrongly on one line leaves the parser in a string for the rest of the file.
it('returns to code after a path, a %r regexp or an interpolation', async () => {
  let factory: Monaco.languages.TokensProviderFactory | undefined
  registerRubyLanguage({
    languages: {
      setLanguageConfiguration: () => ({ dispose() {} }),
      registerTokensProviderFactory: (_id, value) => {
        factory = value
        return { dispose() {} }
      }
    }
  })
  const tokenizer = new MonarchTokenizer({}, {}, 'ruby', compile('ruby', await factory!.create()), {
    getValue: () => 20_000,
    onDidChangeConfiguration: () => ({ dispose() {} })
  })
  const lineStarts = (script: string) => {
    let state = tokenizer.getInitialState()
    return script.split('\n').map((line) => {
      const { tokens, endState } = tokenizer.tokenize(line, true, state)
      state = endState
      return tokens[0].type
    })
  }
  const stuck = [
    'prefix/"etc/app"',
    "  prefix/'etc/app'",
    'HOMEBREW_PREFIX/"opt/foo"',
    '@root/"a/b"',
    'config.root / "a/b"',
    '(dir) /"a/b"',
    'dirs[0]/"a/b"',
    '"a"/"b/c"',
    "'a'/'b/c'",
    'x if (path/"a/b").exist?',
    'until (path/"a/b").exist?',
    'text.sub(%r{#{dir}/}, "")',
    'text[%r{href="#{path}/"}]',
    'text.sub(%r!^#{dir}/!, "")',
    'text[%r{\\A#1/(\\d+)}]',
    'x = "http#{\'s\' if secure?}://"',
    '"a#{b if l.any? { |i| i if i }}b"',
    // A slash that starts a regexp still does.
    'line.split /"/',
    'foo if /"/.match?(line)',
    'foo if / "/.match?(line)',
    'x = (/"/)'
  ].filter(
    (script) =>
      lineStarts(`${script}\n# comment\ndef after`).slice(-2).join() !==
      'comment.ruby,keyword.def.ruby'
  )
  expect(stuck).toEqual([])
  // The last `end` closes the first line, and one without a block does not throw.
  const lastEnd = (script: string) => lineStarts(script).at(-1)
  expect(lastEnd('while x\n  a/b.each do |y|\n  end\nend')).toBe('keyword.while.ruby')
  expect(lastEnd('def a\n  x = if l.any? { |i| i } then 1 else 2 end\nend')).toBe(
    'keyword.def.ruby'
  )
  expect(lastEnd('def a\n  x = if l.any? { |i| i.all? { |j| j } } then 1 else 2 end\nend')).toBe(
    'keyword.def.ruby'
  )
  expect(lastEnd('x = if a\n  b\nend')).toBe('keyword.ruby')
  const assignment = tokenizer.tokenize('x/=2', true, tokenizer.getInitialState())
  expect(assignment.tokens.map(({ type }) => type)).toEqual([
    'identifier.ruby',
    'operator.ruby',
    'number.ruby'
  ])
})
