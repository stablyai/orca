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
    'x=$(echo ${v:-"}" #})',
    "x=$(# don't\n  printf ok\n)",
    "x=$(printf a;# don't\n)",
    "x=$(printf a|# don't\n  cat)",
    "x=$(printf a&&# don't\n  printf b)",
    "x=$(printf a||# don't\n  printf b)",
    // A `#` inside a word is text, so the quote or bracket after it still counts.
    `x=$(echo a#b' c' $# \${#x} 16#ff)`,
    `x=$(echo 'a'#')' "a"#')' $(a)#')')`,
    // Whatever closes at the end of a line must close there.
    "x=$(\n'a'\n$(b)\n${c}\n)",
    "echo $'a'",
    'x=$(ls (#i)*.txt)',
    `x=$(printf %s "\${1//"'"/"'\\''"}")`,
    'x=$(a $(b) "$(c "d #e")")',
    'x=$(echo "`echo "(a"`")',
    `echo "\${1//"'"/"'\\''"}"`
  ].filter((script) => {
    let state = tokenizer.getInitialState()
    const firstTokens = `${script}\n# comment\nif true; then`.split('\n').map((line) => {
      const { tokens, endState } = tokenizer.tokenize(line, true, state)
      state = endState
      return tokens[0].type
    })
    return firstTokens.slice(-2).join() !== 'comment.shell,keyword.shell'
  })
  expect(stuck).toEqual([])
})
