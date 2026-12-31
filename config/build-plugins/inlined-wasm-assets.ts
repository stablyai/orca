import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import type { Plugin } from 'vite'

const INLINED_ATOB_RE = /\batob\(\s*(['"`])([A-Za-z0-9+/=]+)\1\s*\)/
const EXPORT_DEFAULT_BASE64_RE = /\bexport\s+default\s+(['"`])([A-Za-z0-9+/=]+)\1/
const PIERRE_HIGHLIGHTER_SUFFIX = '/@pierre/highlights/dist/highlighter.js'
const PIERRE_WASM_BYTES_FN_RE = /\bfunction wasmBytes\(\s*([A-Za-z_$][\w$]*)\s*\)\s*\{/
const WASM_MAGIC = Buffer.from([0x00, 0x61, 0x73, 0x6d])

type InlinedWasmTarget = {
  id: 'shiki-onig' | 'pierre-highlights' | 'pierre-highlights-emitter'
  moduleSuffix: string
  assetName: string
  devUrlPath: string
  resolvePath: () => string
  extract: (source: string) => Buffer
  buildLoader: (wasmUrlExpression: string) => string
}

const require = createRequire(import.meta.url)

function stripQueryAndHash(id: string): string {
  return id.split('?', 1)[0].split('#', 1)[0]
}

function normalizeModuleId(id: string): string {
  return stripQueryAndHash(id).replaceAll('\\', '/')
}

function assertValidWasmBytes(wasmBytes: Buffer, label: string): Buffer {
  if (wasmBytes.length < 4 || !wasmBytes.subarray(0, 4).equals(WASM_MAGIC)) {
    throw new Error(`[${label}] decoded payload is not a valid WebAssembly binary`)
  }
  return wasmBytes
}

export function extractShikiOnigWasmBytes(source: string): Buffer {
  const match = INLINED_ATOB_RE.exec(source)
  if (!match) {
    throw new Error('[shiki-wasm-asset] could not find base64 payload in wasm-inlined.mjs')
  }
  return assertValidWasmBytes(gunzipSync(Buffer.from(match[2], 'base64')), 'shiki-wasm-asset')
}

export function extractBase64WasmExportBytes(
  source: string,
  label = 'inlined-wasm-assets'
): Buffer {
  const match = EXPORT_DEFAULT_BASE64_RE.exec(source)
  if (!match) {
    throw new Error(`[${label}] could not find base64 default export payload`)
  }
  return assertValidWasmBytes(Buffer.from(match[2], 'base64'), label)
}

export function transformPierreHighlighterWasmBytes(code: string): string {
  const match = PIERRE_WASM_BYTES_FN_RE.exec(code)
  if (!match) {
    throw new Error(
      '[inlined-wasm-assets] could not find wasmBytes() in @pierre/highlights/dist/highlighter.js'
    )
  }
  const param = match[1]
  return code.replace(
    PIERRE_WASM_BYTES_FN_RE,
    `function wasmBytes(${param}) { if (${param} instanceof Uint8Array) return ${param};`
  )
}

function buildShikiLoaderModule(wasmUrlExpression: string): string {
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

function buildUint8ArrayLoaderModule(wasmUrlExpression: string, label: string): string {
  return `const wasmUrl = ${wasmUrlExpression};
const wasmBytes = await fetch(wasmUrl)
  .then((response) => {
    if (!response.ok) {
      throw new Error(\`Failed to load ${label} WASM (\${response.status})\`);
    }
    return response.arrayBuffer();
  })
  .then((buffer) => new Uint8Array(buffer));

export default wasmBytes;
`
}

function resolvePierreHighlightsDistFile(fileName: string): string {
  return join(dirname(require.resolve('@pierre/highlights/package.json')), 'dist', fileName)
}

const INLINED_WASM_TARGETS: readonly InlinedWasmTarget[] = [
  {
    id: 'shiki-onig',
    moduleSuffix: '/@shikijs/engine-oniguruma/dist/wasm-inlined.mjs',
    assetName: 'shiki-onig.wasm',
    devUrlPath: '/@orca-shiki-onig.wasm',
    resolvePath: () => require.resolve('@shikijs/engine-oniguruma/wasm-inlined'),
    extract: extractShikiOnigWasmBytes,
    buildLoader: buildShikiLoaderModule
  },
  {
    id: 'pierre-highlights',
    moduleSuffix: '/@pierre/highlights/dist/highlights.wasm.mjs',
    // Match Vite's ?url asset name for @pierre/highlights/highlights.wasm so renderer and worker builds share one emitted binary.
    assetName: 'highlights.wasm',
    devUrlPath: '/@orca-pierre-highlights.wasm',
    resolvePath: () => resolvePierreHighlightsDistFile('highlights.wasm.mjs'),
    extract: (source) => extractBase64WasmExportBytes(source, 'pierre-highlights-wasm-asset'),
    buildLoader: (wasmUrlExpression) =>
      buildUint8ArrayLoaderModule(wasmUrlExpression, 'Pierre Highlights')
  },
  {
    id: 'pierre-highlights-emitter',
    moduleSuffix: '/@pierre/highlights/dist/emitter.wasm.mjs',
    assetName: 'pierre-highlights-emitter.wasm',
    devUrlPath: '/@orca-pierre-highlights-emitter.wasm',
    resolvePath: () => resolvePierreHighlightsDistFile('emitter.wasm.mjs'),
    extract: (source) => extractBase64WasmExportBytes(source, 'pierre-highlights-emitter-asset'),
    buildLoader: (wasmUrlExpression) =>
      buildUint8ArrayLoaderModule(wasmUrlExpression, 'Pierre Highlights emitter')
  }
]

const TARGETS_BY_DEV_PATH = new Map(
  INLINED_WASM_TARGETS.map((target) => [target.devUrlPath, target])
)

// Emits inlined Shiki and @pierre/highlights WASM blobs as real .wasm assets instead of large base64 JS strings (avoids Defender ObfusScript.A!ml).
export function createInlinedWasmAssetsPlugin(
  options: { keepInlined?: readonly InlinedWasmTarget['id'][] } = {}
): Plugin {
  const keepInlined = new Set(options.keepInlined ?? [])
  let command: 'build' | 'serve' = 'build'
  const cachedWasmBytes = new Map<string, Buffer>()

  const loadWasmBytes = (target: InlinedWasmTarget, filePath?: string): Buffer => {
    const cached = cachedWasmBytes.get(target.id)
    if (cached) {
      return cached
    }
    const resolvedPath = filePath ?? target.resolvePath()
    const wasmBytes = target.extract(readFileSync(resolvedPath, 'utf8'))
    cachedWasmBytes.set(target.id, wasmBytes)
    return wasmBytes
  }

  return {
    name: 'orca-inlined-wasm-assets',
    enforce: 'pre',
    configResolved(config) {
      command = config.command
    },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const pathname = (request.url ?? '').split('?', 1)[0]
        const target = TARGETS_BY_DEV_PATH.get(pathname)
        if (!target || (request.method !== 'GET' && request.method !== 'HEAD')) {
          next()
          return
        }
        const wasmBytes = loadWasmBytes(target)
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
    load: {
      filter: { id: /wasm/ },
      handler(id) {
        const normalizedId = normalizeModuleId(id)
        const target = INLINED_WASM_TARGETS.find((entry) =>
          normalizedId.endsWith(entry.moduleSuffix)
        )
        if (!target || keepInlined.has(target.id)) {
          return null
        }
        const filePath = stripQueryAndHash(id)
        const wasmBytes = loadWasmBytes(target, filePath)
        if (command === 'serve') {
          return target.buildLoader(
            `new URL(${JSON.stringify(target.devUrlPath)}, self.location.href).href`
          )
        }
        const refId = this.emitFile({
          type: 'asset',
          name: target.assetName,
          source: wasmBytes
        })
        return target.buildLoader(`import.meta.ROLLUP_FILE_URL_${refId}`)
      }
    },
    transform: {
      filter: { id: /highlighter\.js/ },
      handler(code, id) {
        if (!normalizeModuleId(id).endsWith(PIERRE_HIGHLIGHTER_SUFFIX)) {
          return null
        }
        return {
          code: transformPierreHighlighterWasmBytes(code),
          map: null
        }
      }
    }
  }
}
