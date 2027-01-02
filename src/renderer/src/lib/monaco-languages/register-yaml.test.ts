// @vitest-environment happy-dom
import type * as Monaco from 'monaco-editor'
import { compile } from 'monaco-editor/esm/vs/editor/standalone/common/monarch/monarchCompile.js'
import { MonarchTokenizer } from 'monaco-editor/esm/vs/editor/standalone/common/monarch/monarchLexer.js'
import { expect, it } from 'vitest'
import { registerYamlLanguage } from './register-yaml'

// A script read as YAML gets keys and comments of its own, and one open brace in it reaches the rest of the file.
it('reads a block scalar as text up to the first line that is not deeper than its key', async () => {
  let factory: Monaco.languages.TokensProviderFactory | undefined
  registerYamlLanguage({
    languages: {
      registerTokensProviderFactory: (_id, value) => {
        factory = value
        return { dispose() {} }
      }
    }
  })
  const tokenizer = new MonarchTokenizer({}, {}, 'yaml', compile('yaml', await factory!.create()), {
    getValue: () => 20_000,
    onDidChangeConfiguration: () => ({ dispose() {} })
  })
  // Every line of a block starts with `text`; no other line does.
  const yaml = [
    'steps:',
    '  - run: |',
    '      text',
    '        text { [ "',
    '',
    '    ',
    '          # text',
    '        text: 1',
    '      text',
    '    # comment',
    '    env: >- # comment',
    '      # text',
    '        text',
    '  - run: |2-  ',
    '    {{ if "{" }}',
    '    {# note #}',
    '      text',
    '  - - &a run: |',
    '      name: >',
    '      with: { a: 1 }',
    '    - run: |-2 # comment',
    '        \ttext',
    '        text',
    'top:',
    '   !t |+',
    '   text',
    '     text',
    ' next:',
    '   !t |+',
    ' next:',
    '   - 1',
    'last: 1'
  ]
  let state = tokenizer.getInitialState()
  const read = yaml.map((line) => {
    const { tokens, endState } = tokenizer.tokenize(line, true, state)
    state = endState
    const kinds = tokens.flatMap(({ type }) => type.replace('.yaml', '').replace('white', '') || [])
    return `${line.trim()} => ${kinds.join(' ')}`
  })
  expect(read).toEqual([
    'steps: => type operators',
    '- run: | => operators type operators operators',
    'text => string',
    'text { [ " => string',
    ' => ',
    ' => ',
    '# text => string',
    'text: 1 => string',
    'text => string',
    '# comment => comment',
    'env: >- # comment => type operators operators comment',
    '# text => string',
    'text => string',
    '- run: |2- => operators type operators operators',
    '{{ if "{" }} => string',
    '{# note #} => string',
    'text => string',
    '- - &a run: | => operators operators namespace type operators operators',
    'name: > => type operators operators',
    'with: { a: 1 } => type operators delimiter.bracket type operators number delimiter.bracket',
    '- run: |-2 # comment => operators type operators operators comment',
    'text => string',
    'text => string',
    'top: => type operators',
    '!t |+ => tag operators',
    'text => string',
    'text => string',
    'next: => type operators',
    '!t |+ => tag operators',
    'next: => type operators',
    '- 1 => operators number',
    'last: 1 => type operators number'
  ])
})
