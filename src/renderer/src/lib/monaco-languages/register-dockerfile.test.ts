import type * as Monaco from 'monaco-editor'
import { compile } from 'monaco-editor/esm/vs/editor/standalone/common/monarch/monarchCompile.js'
import { MonarchTokenizer } from 'monaco-editor/esm/vs/editor/standalone/common/monarch/monarchLexer.js'
import { expect, it } from 'vitest'
import { registerDockerfileLanguage } from './register-dockerfile'

// Docker skips a comment between the lines of an instruction, also inside quotes, so the instruction goes on below it.
it('continues a Dockerfile instruction after a comment between its lines', async () => {
  let factory: Monaco.languages.TokensProviderFactory | undefined
  registerDockerfileLanguage({
    languages: {
      registerTokensProviderFactory: (_id, value) => {
        factory = value
        return { dispose() {} }
      }
    }
  })
  const grammar = compile('dockerfile', await factory!.create())
  const tokenizer = new MonarchTokenizer({}, {}, 'dockerfile', grammar, {
    getValue: () => 20_000,
    onDidChangeConfiguration: () => ({ dispose() {} })
  })
  const dockerfile = [
    'RUN apt-get update \\',
    "    # don't stop here",
    '    && echo "$USER" \\',
    '# last one',
    '    && echo "done"',
    'ARG PACKAGES="\\',
    '  # tools',
    '  curl"',
    String.raw`WORKDIR "C:\"`,
    '# drive',
    'USER node'
  ]
  let state = tokenizer.getInitialState()
  const read = dockerfile.map((line) => {
    const { tokens, endState } = tokenizer.tokenize(line, true, state)
    state = endState
    const kinds = tokens.flatMap(({ type }) => type.replace('.dockerfile', '') || [])
    return `${line.trim()} => ${kinds.join(' ')}`
  })
  expect(read).toEqual([
    'RUN apt-get update \\ => keyword',
    "# don't stop here => comment",
    '&& echo "$USER" \\ => string variable string',
    '# last one => comment',
    '&& echo "done" => string',
    'ARG PACKAGES="\\ => keyword string',
    '# tools => comment',
    'curl" => string',
    String.raw`WORKDIR "C:\" => keyword string string.escape`,
    '# drive => comment',
    'USER node => keyword'
  ])
})
