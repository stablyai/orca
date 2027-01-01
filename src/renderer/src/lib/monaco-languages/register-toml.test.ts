import type * as Monaco from 'monaco-editor'
import { compile } from 'monaco-editor/esm/vs/editor/standalone/common/monarch/monarchCompile.js'
import { MonarchTokenizer } from 'monaco-editor/esm/vs/editor/standalone/common/monarch/monarchLexer.js'
import { expect, it } from 'vitest'
import { registerTomlLanguage } from './register-toml'

// Strings and arrays stay open across lines, so one wrong quote or bracket can recolor the lines below it.
it('reads TOML strings, comments and arrays to where they really end', async () => {
  let factory: Monaco.languages.TokensProviderFactory | undefined
  registerTomlLanguage({
    languages: {
      register: () => {},
      setLanguageConfiguration: () => ({ dispose() {} }),
      registerTokensProviderFactory: (_id, value) => {
        factory = value
        return { dispose() {} }
      }
    }
  })
  const tokenizer = new MonarchTokenizer({}, {}, 'toml', compile('toml', await factory!.create()), {
    getValue: () => 20_000,
    onDidChangeConfiguration: () => ({ dispose() {} })
  })
  const toml = [
    "line-length = 88 # don't",
    "home = 'C:\\demo\\' # it's",
    'since = 2026-12-31 10:00:00Z',
    'text = """',
    'It\'s "[text]"',
    '# text \\"""',
    'text"""" # comment',
    "text = '''",
    '\\',
    "'''",
    '[a."]#" . b] # comment',
    'list = [ # comment',
    '  ["a=", true], # don\'t',
    '',
    '  """set "a=""",',
    '  { "b {" = -inf, d.e = [1] },',
    ']',
    '"a b".c = {}',
    'open = [',
    'next = [1,',
    '[[next]]',
    'open = { a = "text',
    '[next]',
    'next = false',
    '  ["a", 1],',
    '  2 # row'
  ]
  let state = tokenizer.getInitialState()
  const read = toml.map((line) => {
    const { tokens, endState } = tokenizer.tokenize(line, true, state)
    state = endState
    const kinds = tokens.flatMap(({ type }) => type.replace(/\.(toml|ini)$|^white.*/, '') || [])
    return `${line.trim()} => ${kinds.join(' ')}`
  })
  expect(read).toEqual([
    "line-length = 88 # don't => key delimiter number comment",
    "home = 'C:\\demo\\' # it's => key delimiter string comment",
    'since = 2026-12-31 10:00:00Z => key delimiter number',
    'text = """ => key delimiter string',
    'It\'s "[text]" => string',
    '# text \\""" => string string.escape string',
    'text"""" # comment => string comment',
    "text = ''' => key delimiter string",
    '\\ => string',
    "''' => string",
    '[a."]#" . b] # comment => metatag metatag.string metatag comment',
    'list = [ # comment => key delimiter delimiter comment',
    '["a=", true], # don\'t => delimiter string delimiter keyword delimiter comment',
    ' => ',
    '"""set "a=""", => string delimiter',
    '{ "b {" = -inf, d.e = [1] }, => delimiter key.string delimiter number delimiter key delimiter key delimiter delimiter number delimiter delimiter',
    '] => delimiter',
    '"a b".c = {} => key.string delimiter key delimiter delimiter',
    'open = [ => key delimiter delimiter',
    'next = [1, => key delimiter delimiter number delimiter',
    '[[next]] => metatag',
    'open = { a = "text => key delimiter delimiter key delimiter string',
    '[next] => metatag',
    'next = false => key delimiter keyword',
    '["a", 1], => string delimiter number delimiter',
    '2 # row => number comment'
  ])
})
