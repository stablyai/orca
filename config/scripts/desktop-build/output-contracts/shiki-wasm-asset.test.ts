import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import {
  createShikiWasmAssetPlugin,
  extractShikiOnigWasmBytes
} from '../../../build-plugins/shiki-wasm-asset'

const require = createRequire(import.meta.url)

describe('shiki-wasm-asset', () => {
  it('extracts a valid WebAssembly binary from @shikijs/engine-oniguruma/wasm-inlined', () => {
    const inlinedPath = require.resolve('@shikijs/engine-oniguruma/wasm-inlined')
    const wasmBytes = extractShikiOnigWasmBytes(readFileSync(inlinedPath, 'utf8'))
    expect(wasmBytes.subarray(0, 4)).toEqual(Buffer.from([0x00, 0x61, 0x73, 0x6d]))
    expect(wasmBytes.length).toBeGreaterThan(100_000)
  })

  it('rejects missing or non-wasm payloads', () => {
    expect(() => extractShikiOnigWasmBytes('export default null')).toThrow(/base64 payload/)
    const fakeGzip = gzipSync(Buffer.from('not-wasm')).toString('base64')
    expect(() => extractShikiOnigWasmBytes(`atob("${fakeGzip}")`)).toThrow(/WebAssembly binary/)
  })

  it('emits a .wasm asset and strips the inlined base64+gzip blob on POSIX and Windows ids', () => {
    const inlinedPath = require.resolve('@shikijs/engine-oniguruma/wasm-inlined')
    const plugin = createShikiWasmAssetPlugin()
    const emitted: { type: string; name?: string; source?: Uint8Array | string }[] = []
    const load = typeof plugin.load === 'function' ? plugin.load : plugin.load?.handler
    expect(load).toBeDefined()
    if (!load) {
      return
    }

    const ctx = {
      emitFile(asset: { type: string; name?: string; source?: Uint8Array | string }) {
        emitted.push(asset)
        return `ref_${emitted.length}`
      }
    }

    const loaded: unknown = Reflect.apply(load, ctx, [`${inlinedPath}?v=123`])
    expect(typeof loaded).toBe('string')
    if (typeof loaded !== 'string') {
      return
    }
    expect(emitted).toHaveLength(1)
    expect(emitted[0].name).toBe('shiki-onig.wasm')
    expect(loaded).toContain('import.meta.ROLLUP_FILE_URL_ref_1')
    expect(loaded).not.toContain('atob(')
    expect(loaded).not.toContain('DecompressionStream')

    expect(Reflect.apply(load, ctx, ['C:\\repo\\node_modules\\other\\index.mjs'])).toBeNull()
  })
})
