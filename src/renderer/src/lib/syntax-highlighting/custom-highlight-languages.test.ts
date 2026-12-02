// @vitest-environment node
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { expect, it, vi } from 'vitest'

// Why: Oniguruma fetches its WASM, and Node has no base URL for the bundler-provided path.
const onigurumaWasm = createRequire(import.meta.url).resolve('vscode-oniguruma/release/onig.wasm')
vi.stubGlobal(
  'fetch',
  async () =>
    new Response(new Uint8Array(readFileSync(onigurumaWasm)), {
      status: 200,
      headers: { 'Content-Type': 'application/wasm' }
    })
)

const { loadedSyntaxHighlighter, loadSyntaxLanguage } = await import('./syntax-highlighter')

const SOURCE = `struct Index {
  message: string = 'Hello'
}
let count: number = 1
`

it('colors ArkTS through the vendored grammar and TypeScript', async () => {
  expect(await loadSyntaxLanguage('arkts')).toBe('ready')

  const highlighter = loadedSyntaxHighlighter('ets')
  if (!highlighter) {
    throw new Error('the ets grammar did not load')
  }
  const result = highlighter(SOURCE)

  expect(result.outcome).toBe('ok')
  const colorOf = (word: string) =>
    result.lines.flat().find((token) => token.content.trim() === word)

  expect(colorOf('struct')?.light).toBeDefined()
  expect(colorOf('Index')?.light).toBeDefined()
  expect(colorOf('let')?.light).toBeDefined()
})

it('colors an ets fence inside markdown once its grammar loads', async () => {
  const [
    { createHighlighterCore },
    { createOnigurumaEngine },
    { customHighlightLanguage },
    { ARKTS_MARKDOWN_FENCE_GRAMMAR }
  ] = await Promise.all([
    import('shiki/core'),
    import('shiki/engine/oniguruma'),
    import('./custom-highlight-languages'),
    import('../monaco-languages/arkts-markdown-fence')
  ])

  const core = await createHighlighterCore({
    themes: [import('shiki/themes/dark-plus.mjs')],
    langs: [import('shiki/langs/markdown.mjs')],
    engine: createOnigurumaEngine(import('shiki/wasm'))
  })
  const markdown = '```ets\nstruct Index {\n  x: number = 1\n}\n```\n'
  const scopeOfStruct = () =>
    core
      .codeToTokensBase(markdown, {
        lang: 'markdown',
        theme: 'dark-plus',
        includeExplanation: true
      })
      .flat()
      .find((token) => token.content.includes('struct'))
      ?.explanation?.at(-1)
      ?.scopes.at(-1)?.scopeName

  expect(scopeOfStruct()).not.toBe('storage.type.class.ts')

  const arkts = customHighlightLanguage('ets')
  if (!arkts) {
    throw new Error('the ets grammar is not registered')
  }
  await core.loadLanguage(...(await arkts.load()), ARKTS_MARKDOWN_FENCE_GRAMMAR)

  expect(scopeOfStruct()).toBe('storage.type.class.ts')
})
