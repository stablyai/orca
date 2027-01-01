import type * as Monaco from 'monaco-editor'
import { compile } from 'monaco-editor/esm/vs/editor/standalone/common/monarch/monarchCompile.js'
import { MonarchTokenizer } from 'monaco-editor/esm/vs/editor/standalone/common/monarch/monarchLexer.js'
import { expect, it } from 'vitest'
import { registerStylesheetLanguages } from './register-stylesheets'

// Prettier moves a list of values below the property, so the parser has to carry the value over the line break.
it.each(['css', 'scss', 'less'])('reads a %s value that starts on the next line', async (id) => {
  const factories = new Map<string, Monaco.languages.TokensProviderFactory>()
  registerStylesheetLanguages({
    languages: {
      registerTokensProviderFactory: (language, factory) => {
        factories.set(language, factory)
        return { dispose() {} }
      }
    }
  })
  const tokenizer = new MonarchTokenizer(
    {},
    {},
    id,
    compile(id, await factories.get(id)!.create()),
    { getValue: () => 20_000, onDidChangeConfiguration: () => ({ dispose() {} }) }
  )
  const lineStarts = (source: string) => {
    let state = tokenizer.getInitialState()
    return source.split('\n').map((line) => {
      const { tokens, endState } = tokenizer.tokenize(line, true, state)
      state = endState
      return tokens[0]?.type.replace(`.${id}`, '')
    })
  }
  expect(
    lineStarts(`.card {
transition:
opacity 0.2s ease,
transform 0.2s ease;
--_shadow:
inset 0 1px red;
color: red;
}`).slice(1, 7)
  ).toEqual([
    'attribute.name',
    'attribute.value',
    'attribute.value',
    'attribute.name',
    'attribute.value',
    'attribute.name'
  ])
  // None of these may swallow the declaration below them.
  const nextDeclaration = (before: string) => lineStarts(`.card {\n${before}\ncolor: red;`).at(-1)
  expect(
    [
      'transition:',
      'transition:\n.icon {',
      '@media (min-width:\n40em) {',
      // A Less string can go on below.
      ...(id === 'less' ? [] : ['content:\n"abc;']),
      'src:\nurl(https://example.com/a.woff2);'
    ].filter((before) => nextDeclaration(before) !== 'attribute.name')
  ).toEqual([])
})
