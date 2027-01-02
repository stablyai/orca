import type * as Monaco from 'monaco-editor'
import { compile } from 'monaco-editor/esm/vs/editor/standalone/common/monarch/monarchCompile.js'
import { MonarchTokenizer } from 'monaco-editor/esm/vs/editor/standalone/common/monarch/monarchLexer.js'
import { expect, it } from 'vitest'
import { registerStylesheetLanguages } from './register-stylesheets'

// Prettier moves a list of values below the property, so the parser has to carry the value over the line break.
it.each(['css', 'scss', 'less'])('reads %s values and rules over several lines', async (id) => {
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
  const tokenTypes = (source: string) => {
    let state = tokenizer.getInitialState()
    return source.split('\n').map((line) => {
      const { tokens, endState } = tokenizer.tokenize(line, true, state)
      state = endState
      return tokens.map(({ type }) => type.replace(`.${id}`, ''))
    })
  }
  const lineStarts = (source: string) => tokenTypes(source).map(([first]) => first)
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
  expect(lineStarts('.card {\ntransition:\ncolor:red;\n}')[2]).toBe('attribute.name')
  expect(
    lineStarts('.card {\nfilter:\nprogid:DXImageTransform.Microsoft.Alpha(opacity=50);\n}')[2]
  ).toBe('attribute.value')
  expect(tokenTypes('.card {\nbackground-image:\nurl(images/bg.png);\n}')[2]).toContain('string')
  expect(
    lineStarts('.card {\nbackground-image:\nurl(\nhttps://example.com/bg.png\n);\ncolor: red;\n}')
  ).toMatchObject({ 3: 'string', 5: 'attribute.name' })
  expect(lineStarts('.card {\n.icon {')[1]).toMatch(/^tag/)
  // None of these may swallow the declaration below them.
  const nextDeclaration = (before: string) => lineStarts(`.card {\n${before}\ncolor: red;`).at(-1)
  expect(
    [
      'transition:',
      'transition:\n.icon {',
      '@media (min-width:\n40em) {',
      '.icon {\ncolor: red;\n}',
      // One brace too many or too few colors the rest of the file wrong.
      ...(id === 'css' ? ['@supports (display: grid) {\n.icon {\ncolor: red;\n}\n}'] : []),
      ...(id === 'css' ? ['content:"', '[data-x='] : []),
      // A Less string can go on below.
      ...(id === 'less' ? [] : ['content:\n"abc;']),
      ...(id === 'scss' ? ['@error "Unknown size: #{$size}";', '@error "Unknown size'] : []),
      'src:\nurl(https://example.com/a.woff2);'
    ].filter((before) => nextDeclaration(before) !== 'attribute.name')
  ).toEqual([])
})
