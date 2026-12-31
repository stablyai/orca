import type * as Monaco from 'monaco-editor'
import { compile } from 'monaco-editor/esm/vs/editor/standalone/common/monarch/monarchCompile.js'
import { MonarchTokenizer } from 'monaco-editor/esm/vs/editor/standalone/common/monarch/monarchLexer.js'
import { expect, it } from 'vitest'
import { registerShellLanguage } from './register-shell'

// A quote or parenthesis read wrongly on one line leaves the parser in a string for the rest of the file.
it('returns to code after quotes and parentheses in a command', async () => {
  let factory: Monaco.languages.TokensProviderFactory | undefined
  registerShellLanguage({
    languages: {
      registerTokensProviderFactory: (_id, value) => {
        factory = value
        return { dispose() {} }
      }
    }
  })
  const tokenizer = new MonarchTokenizer(
    {},
    {},
    'shell',
    compile('shell', await factory!.create()),
    { getValue: () => 20_000, onDidChangeConfiguration: () => ({ dispose() {} }) }
  )
  const stuck = [
    'ROOT=$(cd "$(dirname "$0")/.." && pwd)',
    `x=$(grep -E '(a|b)' f)`,
    String.raw`sed "s/\"//g" f`,
    'cat <<< "a b"',
    String.raw`x=$(printf $'it\'s')`,
    String.raw`x=$(printf a$'b\'c')`,
    String.raw`x=$(printf 'a\')`,
    `x=$(echo $$'a')`,
    'x=$(echo ${y%%(*})',
    'x=$(echo ${v%%[({]*})',
    'x=$(echo ${v:-"default" #})',
    "x=$(# don't\n)",
    'x=$(ls (#i)*.txt)',
    `x=$(printf %s "\${1//"'"/"'\\''"}")`,
    'x=$(a $(b) "$(c "d #e")")',
    'x=$(echo "`echo "(a"`")'
  ].filter((code) => {
    const endState = code
      .split('\n')
      .reduce(
        (state, line) => tokenizer.tokenize(line, true, state).endState,
        tokenizer.getInitialState()
      )
    return tokenizer.tokenize('# comment', true, endState).tokens[0].type !== 'comment.shell'
  })
  expect(stuck).toEqual([])
})
