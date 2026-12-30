// Perf contract for #66037: one multi-cursor event splices Pierre lines once and only retokenizes edited lines.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { beforeAll, expect, it } from 'vitest'
import type * as Monaco from 'monaco-editor'
import { init, LiveTokenizer, tokenNames } from '@pierre/highlights/core'
import {
  createPierreTokensProviderFromRuntime,
  defaultPierreScopeMapper
} from './pierre-token-provider'

const require = createRequire(import.meta.url)
beforeAll(() => {
  init(new WebAssembly.Module(readFileSync(require.resolve('@pierre/highlights/highlights.wasm'))))
})

type SplicingState = Monaco.languages.IState & {
  orcaSpliceLines(changes: Monaco.editor.IModelContentChange[]): void
}

function createProvider(): Monaco.languages.TokensProvider {
  const runtime = { LiveTokenizer, tokenNames }
  return createPierreTokensProviderFromRuntime(
    runtime,
    'groovy',
    defaultPierreScopeMapper('groovy')
  )
}

it('retokenizes only edited lines after a batched multi-cursor edit', () => {
  const provider = createProvider()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the Monaco patch calls this hook on the provider's initial state.
  const initial = provider.getInitialState() as SplicingState
  let doc = Array.from({ length: 2000 }, (_, i) => (i % 3 ? `int a${i} = 1` : '/* c */ foo()'))
  let states: (Monaco.languages.IState | null)[] = doc.map(() => null)
  let tokens: Monaco.languages.IToken[][] = doc.map(() => [])
  let invalid = doc.map(() => true)
  // Mirrors Monaco's state store: retokenize from the first invalid line until end states converge.
  const retokenize = (): number => {
    let calls = 0
    for (let i = invalid.indexOf(true); i !== -1; i = invalid.indexOf(true, i)) {
      calls++
      const result = provider.tokenize(doc[i], i === 0 ? initial : states[i - 1]!)
      tokens[i] = result.tokens
      invalid[i] = false
      if (!states[i]?.equals(result.endState)) {
        states[i] = result.endState
        invalid[i + 1] = i + 1 < doc.length
      }
    }
    return calls
  }
  retokenize()

  // 100 cursors, bottom to top: each splits its line and edits the same line's start.
  const changes: Monaco.editor.IModelContentChange[] = []
  for (let line = 1981; line >= 1; line -= 20) {
    const end = doc[line - 1].length + 1
    changes.push(
      {
        range: { startLineNumber: line, startColumn: end, endLineNumber: line, endColumn: end },
        text: '\nint b = 2',
        rangeOffset: 0,
        rangeLength: 0
      },
      {
        range: { startLineNumber: line, startColumn: 1, endLineNumber: line, endColumn: 1 },
        text: 'x',
        rangeOffset: 0,
        rangeLength: 0
      }
    )
  }
  for (const { range, text } of changes) {
    const i = range.startLineNumber - 1
    const pieces = (
      doc[i].slice(0, range.startColumn - 1) +
      text +
      doc[i].slice(range.endColumn - 1)
    ).split('\n')
    doc.splice(i, 1, ...pieces)
    states.splice(i, 0, ...Array<null>(pieces.length - 1).fill(null))
    tokens.splice(i, 1, ...pieces.map(() => []))
    invalid.splice(i, 1, ...pieces.map(() => true))
  }
  initial.orcaSpliceLines(changes)

  // 200 edited lines plus the lines whose tokens Pierre reports changed; same as applying each change alone.
  expect(retokenize()).toBe(234)
  const fresh = createProvider()
  let state = fresh.getInitialState()
  expect(tokens).toEqual(
    doc.map((line) => {
      const result = fresh.tokenize(line, state)
      state = result.endState
      return result.tokens
    })
  )
})
