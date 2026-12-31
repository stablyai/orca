import type * as Monaco from 'monaco-editor'
import { compile } from 'monaco-editor/esm/vs/editor/standalone/common/monarch/monarchCompile.js'
import { MonarchTokenizer } from 'monaco-editor/esm/vs/editor/standalone/common/monarch/monarchLexer.js'
import { expect, it } from 'vitest'
import { registerRubyLanguage } from './register-ruby'

// A slash or brace read wrongly on one line leaves the parser in a string for the rest of the file.
it('returns to code after a path, a %r regexp or an interpolation', async () => {
  let factory: Monaco.languages.TokensProviderFactory | undefined
  registerRubyLanguage({
    languages: {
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
    // A slash that starts a regexp still does.
    'line.split /"/',
    'foo if /"/.match?(line)',
    'foo if / "/.match?(line)',
    'x = (/"/)'
  ].filter((script) => {
    let state = tokenizer.getInitialState()
    const firstTokens = `${script}\n# comment\ndef after`.split('\n').map((line) => {
      const { tokens, endState } = tokenizer.tokenize(line, true, state)
      state = endState
      return tokens[0].type
    })
    return firstTokens.slice(-2).join() !== 'comment.ruby,keyword.def.ruby'
  })
  expect(stuck).toEqual([])
})
