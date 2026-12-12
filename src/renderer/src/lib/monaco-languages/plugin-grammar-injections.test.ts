import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { beforeAll, describe, expect, it } from 'vitest'
import { INITIAL } from 'shiki/textmate'
import * as oniguruma from 'vscode-oniguruma'
import {
  parsePluginGrammarArtifact,
  parsePluginSyntaxPayload,
  validatePluginGrammarIncludes
} from '../../../../shared/plugins/artifacts/plugin-syntax-artifact'
import { compilePluginGrammar, onigLibrary } from './plugin-grammar-tokenization'

const grammar = {
  scopeName: 'text.example',
  patterns: [],
  repository: { expression: { match: 'hello', name: 'keyword.example' } },
  injections: { 'L:text.example': { patterns: [{ include: '#expression' }] } }
}

beforeAll(async () => {
  const require = createRequire(import.meta.url)
  const wasm = readFileSync(require.resolve('vscode-oniguruma/release/onig.wasm'))
  await oniguruma.loadWASM(wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength))
})

describe('plugin grammar injections', () => {
  it('preserves and validates injected rules through the payload and highlights them', () => {
    const parsed = parsePluginGrammarArtifact(JSON.stringify(grammar), 'text.example')
    validatePluginGrammarIncludes([parsed])
    const payload = parsePluginSyntaxPayload({
      id: 'plugin:example',
      revision: '1',
      scopeName: 'text.example',
      grammars: [parsed],
      configuration: {}
    })
    expect(payload).not.toBeNull()
    const compiled = compilePluginGrammar('text.example', payload!.grammars, onigLibrary(oniguruma))
    expect(compiled).not.toBeNull()
    const tokens = compiled!.grammar.tokenizeLine('hello', INITIAL).tokens
    expect(tokens[0]?.scopes).toContain('keyword.example')
    compiled!.dispose()
  })

  it('rejects unresolved includes inside injected rules', () => {
    const parsed = parsePluginGrammarArtifact(
      JSON.stringify({ ...grammar, injections: { 'L:text.example': { include: '#missing' } } }),
      'text.example'
    )
    expect(() => validatePluginGrammarIncludes([parsed])).toThrow(
      'grammar include #missing does not resolve inside the plugin'
    )
  })
})
