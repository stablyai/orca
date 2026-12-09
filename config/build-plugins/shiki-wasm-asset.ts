import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { gunzipSync } from 'node:zlib'
import type { Plugin } from 'vite'

const SHIKI_WASM_INLINED_SUFFIX = '/@shikijs/engine-oniguruma/dist/wasm-inlined.mjs'
const DEV_WASM_URL_PATH = '/@orca-shiki-onig.wasm'
const INLINED_ATOB_RE = /\batob\(\s*(['"`])([A-Za-z0-9+/=]+)\1\s*\)/
const WASM_MAGIC = Buffer.from([0x00, 0x61, 0x73, 0x6d])

function isShikiWasmInlinedModule(id: string): boolean {
  const cleanId = id.split('?', 1)[0].split('#', 1)[0].replaceAll('\\', '/')
  return cleanId.endsWith(SHIKI_WASM_INLINED_SUFFIX)
}

export function extractShikiOnigWasmBytes(source: string): Buffer {
  const match = INLINED_ATOB_RE.exec(source)
  if (!match) {
    throw new Error('[shiki-wasm-asset] could not find base64 payload in wasm-inlined.mjs')
  }
  const wasmBytes = gunzipSync(Buffer.from(match[2], 'base64'))
  if (wasmBytes.length < 4 || !wasmBytes.subarray(0, 4).equals(WASM_MAGIC)) {
    throw new Error('[shiki-wasm-asset] decoded payload is not a valid WebAssembly binary')
  }
  return wasmBytes
}

function buildLoaderModule(wasmUrlExpression: string): string {
  return `const wasmUrl = ${wasmUrlExpression};
const wasmBinaryPromise = fetch(wasmUrl)
  .then((response) => {
    if (!response.ok) {
      throw new Error(\`Failed to load Shiki Oniguruma WASM (\${response.status})\`);
    }
    return response.arrayBuffer();
  })
  .then((buffer) => new Uint8Array(buffer));
const getWasmInstance = async (info) =>
  WebAssembly.instantiate(await wasmBinaryPromise, info).then((wasm) => wasm.instance.exports);

export { getWasmInstance as default, getWasmInstance, wasmBinaryPromise };
`
}

// Emits @shikijs/engine-oniguruma's WASM as a real .wasm asset instead of a 212KB base64+gzip JS blob (avoids Defender ObfusScript.A!ml).
export function createShikiWasmAssetPlugin(): Plugin {
  let command: 'build' | 'serve' = 'build'
  let cachedWasmBytes: Buffer | undefined

  const loadWasmBytes = (filePath?: string): Buffer => {
    if (!cachedWasmBytes) {
      const resolvedPath =
        filePath ?? createRequire(import.meta.url).resolve('@shikijs/engine-oniguruma/wasm-inlined')
      cachedWasmBytes = extractShikiOnigWasmBytes(readFileSync(resolvedPath, 'utf8'))
    }
    return cachedWasmBytes
  }

  return {
    name: 'orca-shiki-wasm-asset',
    enforce: 'pre',
    configResolved(config) {
      command = config.command
    },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const pathname = (request.url ?? '').split('?', 1)[0]
        if (
          pathname !== DEV_WASM_URL_PATH ||
          (request.method !== 'GET' && request.method !== 'HEAD')
        ) {
          next()
          return
        }
        const wasmBytes = loadWasmBytes()
        response.statusCode = 200
        response.setHeader('Content-Type', 'application/wasm')
        response.setHeader('Content-Length', wasmBytes.length)
        if (request.method === 'HEAD') {
          response.end()
          return
        }
        response.end(wasmBytes)
      })
    },
    load(id) {
      if (!isShikiWasmInlinedModule(id)) {
        return null
      }
      const filePath = id.split('?', 1)[0].split('#', 1)[0]
      const wasmBytes = loadWasmBytes(filePath)
      if (command === 'serve') {
        return buildLoaderModule(
          `new URL(${JSON.stringify(DEV_WASM_URL_PATH)}, self.location.href).href`
        )
      }
      const refId = this.emitFile({
        type: 'asset',
        name: 'shiki-onig.wasm',
        source: wasmBytes
      })
      return buildLoaderModule(`import.meta.ROLLUP_FILE_URL_${refId}`)
    }
  }
}
