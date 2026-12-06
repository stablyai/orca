// @vitest-environment happy-dom
import * as monaco from 'monaco-editor'
import { expect, it, vi } from 'vitest'
import { detectLanguage } from '../../../../shared/editor-language/editor-language-detect'
import { registerOdinLanguage } from './register-odin'

vi.mock('../syntax-highlighting/oniguruma', async () => {
  const { readFileSync } = await import('node:fs')
  const { createRequire } = await import('node:module')
  const oniguruma = await import('vscode-oniguruma')
  const wasmPath = createRequire(import.meta.url).resolve('vscode-oniguruma/release/onig.wasm')
  return {
    loadOniguruma: async () => {
      await oniguruma.loadWASM(readFileSync(wasmPath))
      return oniguruma
    }
  }
})

it('detects and tokenizes Odin source using the bundled grammar', async () => {
  const language = detectLanguage('src/main.odin')
  expect(language).toBe('odin')
  registerOdinLanguage(monaco)

  const source = 'package main\nmain :: proc() {\n  count: int = 42 // value\n}'
  const lines = source.split('\n')
  let tokens: monaco.Token[][] = []
  const typeAt = (line: number, text: string) =>
    tokens[line].findLast((token) => token.offset <= lines[line].indexOf(text))?.type

  await vi.waitFor(() => {
    tokens = monaco.editor.tokenize(source, language)
    expect(typeAt(0, 'package')).toMatch(/^keyword\./)
  })
  expect(typeAt(1, 'proc')).toMatch(/^(keyword|type)\./)
  expect(typeAt(2, 'int')).toMatch(/^type\./)
  expect(typeAt(2, '42')).toMatch(/^number\./)
  expect(typeAt(2, '//')).toMatch(/^comment\./)
})
