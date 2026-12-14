import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { build as viteBuild } from 'vite'
import { describe, expect, it } from 'vitest'
import {
  createInlinedWasmAssetsPlugin,
  extractBase64WasmExportBytes,
  extractShikiOnigWasmBytes,
  transformPierreHighlighterWasmBytes
} from '../../../build-plugins/inlined-wasm-assets'
import { createPierreHighlightsCoreAliasPlugin } from '../../../build-plugins/pierre-highlights-core-alias'
import { createPierreDiffsShikiStubPlugin } from '../../../build-plugins/pierre-diffs-shiki-stub'

const require = createRequire(import.meta.url)
const WASM_MAGIC = Buffer.from([0x00, 0x61, 0x73, 0x6d])
const BASE64_WASM_MAGIC = 'AGFzbQ'

function pierreHighlightsDistPath(fileName: string): string {
  return join(dirname(require.resolve('@pierre/highlights/package.json')), 'dist', fileName)
}

describe('inlined-wasm-assets', () => {
  it('extracts valid WebAssembly binaries from Shiki and @pierre/highlights inlined modules', () => {
    const shikiPath = require.resolve('@shikijs/engine-oniguruma/wasm-inlined')
    const shikiBytes = extractShikiOnigWasmBytes(readFileSync(shikiPath, 'utf8'))
    expect(shikiBytes.subarray(0, 4)).toEqual(WASM_MAGIC)
    expect(shikiBytes.length).toBeGreaterThan(100_000)

    const highlightsBytes = extractBase64WasmExportBytes(
      readFileSync(pierreHighlightsDistPath('highlights.wasm.mjs'), 'utf8'),
      'pierre-highlights'
    )
    expect(highlightsBytes.subarray(0, 4)).toEqual(WASM_MAGIC)
    expect(highlightsBytes.length).toBeGreaterThan(300_000)

    const emitterBytes = extractBase64WasmExportBytes(
      readFileSync(pierreHighlightsDistPath('emitter.wasm.mjs'), 'utf8'),
      'pierre-highlights-emitter'
    )
    expect(emitterBytes.subarray(0, 4)).toEqual(WASM_MAGIC)
    expect(emitterBytes.length).toBeGreaterThan(4_000)
  })

  it('rejects missing or non-wasm payloads and unrecognized highlighter signatures', () => {
    expect(() => extractShikiOnigWasmBytes('export default null')).toThrow(/base64 payload/)
    const fakeGzip = gzipSync(Buffer.from('not-wasm')).toString('base64')
    expect(() => extractShikiOnigWasmBytes(`atob("${fakeGzip}")`)).toThrow(/WebAssembly binary/)

    expect(() => extractBase64WasmExportBytes('export default null')).toThrow(
      /base64 default export/
    )
    const fakeRaw = Buffer.from('not-wasm').toString('base64')
    expect(() => extractBase64WasmExportBytes(`export default "${fakeRaw}"`)).toThrow(
      /WebAssembly binary/
    )

    expect(() => transformPierreHighlighterWasmBytes('export function other() {}')).toThrow(
      /wasmBytes/
    )
  })

  it('emits .wasm assets and strips base64 payloads for Shiki and @pierre/highlights on POSIX and Windows ids', () => {
    const plugin = createInlinedWasmAssetsPlugin()
    const emitted: { type: string; name?: string; source?: Uint8Array | string }[] = []
    const load = typeof plugin.load === 'function' ? plugin.load : plugin.load?.handler
    const transform =
      typeof plugin.transform === 'function' ? plugin.transform : plugin.transform?.handler
    expect(load).toBeDefined()
    expect(transform).toBeDefined()
    if (!load || !transform) {
      return
    }

    const ctx = {
      emitFile(asset: { type: string; name?: string; source?: Uint8Array | string }) {
        emitted.push(asset)
        return `ref_${emitted.length}`
      }
    }

    const cases = [
      {
        id: `${require.resolve('@shikijs/engine-oniguruma/wasm-inlined')}?v=123`,
        assetName: 'shiki-onig.wasm',
        forbidden: ['atob(', 'DecompressionStream', 'H4sI']
      },
      {
        id: `${pierreHighlightsDistPath('highlights.wasm.mjs')}?v=123`,
        assetName: 'highlights.wasm',
        forbidden: ['atob(', BASE64_WASM_MAGIC]
      },
      {
        id: `${pierreHighlightsDistPath('emitter.wasm.mjs')}#hash`,
        assetName: 'pierre-highlights-emitter.wasm',
        forbidden: ['atob(', BASE64_WASM_MAGIC]
      }
    ] as const

    cases.forEach((testCase, index) => {
      const loaded: unknown = Reflect.apply(load, ctx, [testCase.id])
      expect(typeof loaded).toBe('string')
      if (typeof loaded !== 'string') {
        return
      }
      expect(emitted[index]?.name).toBe(testCase.assetName)
      expect(loaded).toContain(`import.meta.ROLLUP_FILE_URL_ref_${index + 1}`)
      for (const token of testCase.forbidden) {
        expect(loaded).not.toContain(token)
      }
    })

    const highlighterPath = pierreHighlightsDistPath('highlighter.js')
    const transformed: unknown = Reflect.apply(transform, ctx, [
      readFileSync(highlighterPath, 'utf8'),
      highlighterPath.replaceAll('/', '\\')
    ])
    expect(
      typeof transformed === 'object' &&
        transformed !== null &&
        'code' in transformed &&
        typeof transformed.code === 'string'
    ).toBe(true)
    if (
      typeof transformed === 'object' &&
      transformed !== null &&
      'code' in transformed &&
      typeof transformed.code === 'string'
    ) {
      expect(transformed.code).toContain('if (wasm instanceof Uint8Array) return wasm;')
    }

    expect(Reflect.apply(load, ctx, ['C:\\repo\\node_modules\\other\\index.mjs'])).toBeNull()
    expect(
      Reflect.apply(transform, ctx, ['export const x = 1', 'C:\\repo\\node_modules\\other\\a.js'])
    ).toBeNull()
  })

  it('builds @pierre/highlights with real .wasm assets and no base64 WASM in any JS chunk', async () => {
    const virtualEntry = '\0virtual-pierre-highlights-entry'
    const result = await viteBuild({
      configFile: false,
      logLevel: 'silent',
      plugins: [
        createInlinedWasmAssetsPlugin(),
        {
          name: 'virtual-pierre-highlights-entry',
          resolveId(id) {
            return id === virtualEntry ? virtualEntry : null
          },
          load(id) {
            if (id !== virtualEntry) {
              return null
            }
            return `import { codeToTokens, createHighlighter } from '@pierre/highlights'
import highlightsWasmUrl from '@pierre/highlights/highlights.wasm?url'
export { codeToTokens, createHighlighter, highlightsWasmUrl }
`
          }
        }
      ],
      build: {
        write: false,
        target: 'es2022',
        minify: 'oxc',
        rollupOptions: {
          input: virtualEntry,
          preserveEntrySignatures: 'strict'
        }
      }
    })

    const outputs = (Array.isArray(result) ? result : [result]).flatMap((entry) =>
      'output' in entry ? entry.output : []
    )
    const assets = outputs.filter((item) => item.type === 'asset')
    const chunks = outputs.filter((item) => item.type === 'chunk')

    const highlightsAssets = assets.filter((asset) =>
      /(?:^|\/)highlights-[^/]+\.wasm$/.test(asset.fileName)
    )
    const duplicatePierreHighlightsAssets = assets.filter(
      (asset) =>
        asset.fileName.includes('pierre-highlights-') &&
        !asset.fileName.includes('pierre-highlights-emitter-') &&
        asset.fileName.endsWith('.wasm')
    )
    const emitterAsset = assets.find(
      (asset) =>
        asset.fileName.includes('pierre-highlights-emitter-') && asset.fileName.endsWith('.wasm')
    )
    expect(highlightsAssets).toHaveLength(1)
    expect(duplicatePierreHighlightsAssets).toHaveLength(0)
    const highlightsAsset = highlightsAssets[0]
    expect(highlightsAsset).toBeDefined()
    expect(emitterAsset).toBeDefined()

    for (const asset of [highlightsAsset, emitterAsset]) {
      expect(asset?.source).toBeInstanceOf(Uint8Array)
      if (!(asset?.source instanceof Uint8Array)) {
        continue
      }
      expect(Buffer.from(asset.source.subarray(0, 4))).toEqual(WASM_MAGIC)
      await expect(WebAssembly.compile(asset.source)).resolves.toBeInstanceOf(WebAssembly.Module)
    }

    expect(chunks.length).toBeGreaterThan(0)
    for (const chunk of chunks) {
      expect(chunk.code).not.toContain(BASE64_WASM_MAGIC)
    }
  })

  it('builds the renderer lazy highlighter entries without base64 WASM or top-level WASM fetch', async () => {
    const virtualEntry = '\0virtual-renderer-lazy-highlights'
    const result = await viteBuild({
      configFile: false,
      logLevel: 'silent',
      plugins: [
        createInlinedWasmAssetsPlugin(),
        {
          name: 'virtual-renderer-lazy-highlights',
          resolveId(id) {
            return id === virtualEntry ? virtualEntry : null
          },
          load(id) {
            if (id !== virtualEntry) {
              return null
            }
            return `export { highlightMarkdownCodeSpans } from './src/renderer/src/lib/markdown/markdown-code-highlight.ts'
export { loadSyntaxLanguage } from './src/renderer/src/lib/syntax-highlighting/syntax-highlighter.ts'
`
          }
        }
      ],
      build: {
        write: false,
        target: 'es2022',
        minify: 'oxc',
        rollupOptions: {
          input: virtualEntry,
          preserveEntrySignatures: 'strict'
        }
      }
    })

    const outputs = (Array.isArray(result) ? result : [result]).flatMap((entry) =>
      'output' in entry ? entry.output : []
    )
    const assets = outputs.filter((item) => item.type === 'asset')
    const chunks = outputs.filter((item) => item.type === 'chunk')

    const wasmAsset = assets.find(
      (asset) => asset.fileName.includes('highlights-') && asset.fileName.endsWith('.wasm')
    )
    expect(wasmAsset?.source).toBeInstanceOf(Uint8Array)
    if (wasmAsset?.source instanceof Uint8Array) {
      expect(Buffer.from(wasmAsset.source.subarray(0, 4))).toEqual(WASM_MAGIC)
      await expect(WebAssembly.compile(wasmAsset.source)).resolves.toBeInstanceOf(
        WebAssembly.Module
      )
    }

    expect(chunks.length).toBeGreaterThan(0)
    for (const chunk of chunks) {
      expect(chunk.code).not.toContain(BASE64_WASM_MAGIC)
    }

    const chunksByFile = new Map(chunks.map((chunk) => [chunk.fileName, chunk]))
    const entry = chunks.find((chunk) => chunk.isEntry)
    expect(entry).toBeDefined()
    const staticClosure = new Set<string>()
    const pending = entry ? [entry.fileName] : []
    while (pending.length > 0) {
      const fileName = pending.pop()!
      if (staticClosure.has(fileName)) {
        continue
      }
      staticClosure.add(fileName)
      const chunk = chunksByFile.get(fileName)
      expect(chunk?.code).not.toMatch(/\bawait\s+fetch\b/)
      for (const imp of chunk?.imports ?? []) {
        pending.push(imp)
      }
    }
  })

  it('keeps top-level await out of the renderer highlighter and diff graph', async () => {
    const virtualEntry = '\0virtual-renderer-diffs-highlights'
    const result = await viteBuild({
      configFile: false,
      logLevel: 'silent',
      plugins: [
        createInlinedWasmAssetsPlugin({ keepInlined: ['pierre-highlights-emitter'] }),
        createPierreHighlightsCoreAliasPlugin(),
        {
          name: 'virtual-renderer-diffs-highlights',
          resolveId(id) {
            return id === virtualEntry ? virtualEntry : null
          },
          load(id) {
            if (id !== virtualEntry) {
              return null
            }
            return `export { preloadHighlighter } from '@pierre/diffs'
export { init, createHighlighter } from '@pierre/highlights/core'
`
          }
        }
      ],
      build: {
        write: false,
        target: 'es2022',
        minify: 'oxc',
        rollupOptions: { input: virtualEntry, preserveEntrySignatures: 'strict' }
      }
    })
    const chunks = (Array.isArray(result) ? result : [result])
      .flatMap((entry) => ('output' in entry ? entry.output : []))
      .filter((item) => item.type === 'chunk')
    expect(chunks.length).toBeGreaterThan(0)
    for (const chunk of chunks) {
      // One top-level await turns off chunk merging for the whole renderer (64 -> 800+ boot chunks).
      expect(chunk.code).not.toMatch(/\bawait\s+fetch\(/)
      // The 397 KB highlights module stays a .wasm asset.
      expect(chunk.code).not.toMatch(/AGFzbQ[A-Za-z0-9+/=]{100000}/)
    }
  })

  it('stubs @pierre/diffs Shiki backend without affecting non-diffs Shiki importers', async () => {
    const stubPlugin = createPierreDiffsShikiStubPlugin()
    const resolveId =
      typeof stubPlugin.resolveId === 'function'
        ? stubPlugin.resolveId
        : stubPlugin.resolveId?.handler
    expect(resolveId).toBeDefined()
    if (resolveId) {
      expect(
        Reflect.apply(resolveId, {}, [
          'shiki/langs',
          '/repo/src/renderer/src/lib/monaco-languages/markdown-textmate-tokens.ts'
        ])
      ).toBeNull()
      expect(
        Reflect.apply(resolveId, {}, [
          'shiki/textmate',
          'C:\\repo\\src\\renderer\\src\\lib\\monaco-languages\\plugin-grammar-tokenization.ts'
        ])
      ).toBeNull()
      expect(
        Reflect.apply(resolveId, {}, [
          './backends/shiki.js',
          'C:\\repo\\node_modules\\@pierre\\diffs\\dist\\highlighter\\shared_highlighter.js'
        ])
      ).toBe('\0orca-pierre-diffs-shiki-backend-stub')
      expect(
        Reflect.apply(resolveId, {}, [
          './shiki-BiRzyv0z.js',
          '/repo/node_modules/@pierre/diffs/dist/worker/workerHandlers-D3BjRv3K.js'
        ])
      ).toBe('\0orca-pierre-diffs-shiki-backend-stub')
    }

    const virtualEntry = '\0virtual-pierre-diffs-no-shiki'
    const result = await viteBuild({
      configFile: false,
      logLevel: 'silent',
      plugins: [
        createInlinedWasmAssetsPlugin({ keepInlined: ['pierre-highlights-emitter'] }),
        createPierreHighlightsCoreAliasPlugin(),
        createPierreDiffsShikiStubPlugin(),
        {
          name: 'virtual-pierre-diffs-no-shiki',
          resolveId(id) {
            return id === virtualEntry ? virtualEntry : null
          },
          load(id) {
            if (id !== virtualEntry) {
              return null
            }
            return `export { preloadHighlighter, resolveLanguage } from '@pierre/diffs'
export { WorkerPoolManager } from '@pierre/diffs/worker'
`
          }
        }
      ],
      build: {
        write: false,
        target: 'es2022',
        minify: 'oxc',
        rollupOptions: { input: virtualEntry, preserveEntrySignatures: 'strict' }
      }
    })

    const outputs = (Array.isArray(result) ? result : [result]).flatMap((entry) =>
      'output' in entry ? entry.output : []
    )
    const assets = outputs.filter((item) => item.type === 'asset')
    const chunks = outputs.filter((item) => item.type === 'chunk')

    expect(assets.some((asset) => asset.fileName.includes('shiki-onig'))).toBe(false)
    expect(chunks.some((chunk) => chunk.code.includes('createOnigurumaEngine'))).toBe(false)
    expect(chunks.some((chunk) => chunk.code.includes('shiki-onig'))).toBe(false)
  })
})
