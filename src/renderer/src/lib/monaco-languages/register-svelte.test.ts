// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api.js'
import { init } from '@pierre/highlights/core'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { registerSvelteLanguage } from './register-svelte'

// The production registration wires its tokens provider through the async @pierre
// factory, whose runtime loader fetches the WASM via a Vite `?url` import. There is
// no dev server under vitest, so serve the same bytes from disk.
const require = createRequire(import.meta.url)
beforeAll(() => {
  const wasmPath = require.resolve('@pierre/highlights/highlights.wasm')
  const wasm = readFileSync(wasmPath)
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(wasm, { status: 200 }))
  )
  init(new WebAssembly.Module(wasm))
})

const SOURCE = [
  '<svelte:window',
  '  onkeydown={(e) => {',
  '    const held = e.altKey',
  "    if (held && e.code === 'KeyR') {",
  '      e.preventDefault()',
  '      return',
  '    }',
  '    // Plain-HTML text in .svelte once Monarch pops TypeScript on the inner "}".',
  '    const code = e.code',
  "    if (code === 'F6') {",
  '      e.preventDefault()',
  '      return',
  '    }',
  '  }}',
  '/>'
].join('\n')

const typeAt = (
  tokens: monaco.Token[][],
  lineNumber: number,
  needle: string
): string | undefined => {
  const offset = SOURCE.split('\n')[lineNumber - 1].indexOf(needle)
  return tokens[lineNumber - 1].findLast((token) => token.offset <= offset)?.type
}

// Needs 20s: green waits on the async WASM tokens-provider factory via vi.waitFor; red (pre-fix) must exhaust waitFor's own 12s to surface the assertion diff.
it('keeps markup attribute expressions as TypeScript across nested braces', async () => {
  registerSvelteLanguage(monaco)

  await vi.waitFor(
    () => {
      const tokens = monaco.editor.tokenize(SOURCE, 'svelte')
      expect(typeAt(tokens, 3, 'const')).toBe('keyword.svelte')
    },
    { timeout: 12_000, interval: 250 }
  )

  const tokens = monaco.editor.tokenize(SOURCE, 'svelte')
  // After the nested `{` on line 2 and the inner `}` on line 7, handlers stay TypeScript.
  expect(typeAt(tokens, 3, 'const')).toBe('keyword.svelte')
  expect(typeAt(tokens, 4, 'if')).toBe('keyword.flow.svelte')
  expect(typeAt(tokens, 4, "'KeyR'")).toBe('string.svelte')
  // Line 7 closes the arrow-function body; line 8 is a comment, not markup text.
  expect(typeAt(tokens, 8, 'Plain-HTML')).toBe('comment.svelte')
  // A `{` ending the line still re-enters the expression language.
  expect(typeAt(tokens, 9, 'const')).toBe('keyword.svelte')
  expect(typeAt(tokens, 10, "'F6'")).toBe('string.svelte')
  // Markup remains tagged outside expressions.
  expect(typeAt(tokens, 15, '/>')).toBe('delimiter.html.svelte')
}, 20_000)

afterEach(() => {
  vi.unstubAllGlobals()
})
