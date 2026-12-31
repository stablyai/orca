import { createHash } from 'node:crypto'
import { posix } from 'node:path'
import {
  resolvePluginModuleSpecifier,
  type PluginFileAliasResolver,
  type PluginFileExists
} from './plugin-frame-module-resolution'
import {
  createPluginSourceTranspileClient,
  type PluginSourceTranspile
} from '../plugin-source-transpile-client'
import {
  PLUGIN_SOURCE_TRANSPILER_ID,
  type PluginSourceTranspiled
} from '../source-transpilation/plugin-source-transpile-protocol'
import { parsePluginTranspileFailure } from '../source-transpilation/plugin-source-transpile-failure'
import { pluginSourceMapPrelude } from '#shared/plugins/frames/plugin-frame-source-map-prelude'
import { nextRetryDelayMs } from '../../../sqlite/row-cache/row-cache-failure'
import { PLUGIN_SOURCE_MODULE_MAX_BYTES } from '#shared/plugins/frames/plugin-frame-entry-limits'

const CACHE_MAX_ENTRIES = 128
const CACHE_MAX_CHARS = 8 * 1024 * 1024
const CACHE_IDLE_EVICT_MS = 5 * 60_000
// A transient failure is served from cache until a retry delay that doubles while it repeats.
const TRANSIENT_RETRY = { minMs: 1_000, maxMs: 60_000 }

type CachedTranspileEntry = {
  value: PluginSourceTranspiled
  chars: number
  retryDelayMs: number
  retryAt: number
}

function createTranspileResultCache() {
  const cache = new Map<string, CachedTranspileEntry>()
  let cachedChars = 0
  let idleTimer: ReturnType<typeof setTimeout> | null = null

  const touchIdleTimer = (): void => {
    if (idleTimer !== null) {
      clearTimeout(idleTimer)
    }
    if (cache.size === 0) {
      idleTimer = null
      return
    }
    idleTimer = setTimeout(() => {
      idleTimer = null
      cache.clear()
      cachedChars = 0
    }, CACHE_IDLE_EVICT_MS)
    idleTimer.unref?.()
  }

  return {
    get(key: string): CachedTranspileEntry | undefined {
      return cache.get(key)
    },
    touch(key: string, entry: CachedTranspileEntry): void {
      cache.delete(key)
      cache.set(key, entry)
      touchIdleTimer()
    },
    remember(
      key: string,
      value: PluginSourceTranspiled,
      retryDelayMs: number
    ): PluginSourceTranspiled {
      const previous = cache.get(key)
      if (previous) {
        cache.delete(key)
        cachedChars -= previous.chars
      }
      const chars = value.ok ? value.code.length + value.mappings.length : value.message.length
      const retryAt = retryDelayMs ? performance.now() + retryDelayMs : Infinity
      cache.set(key, { value, chars, retryDelayMs, retryAt })
      cachedChars += chars
      for (const [oldest, entry] of cache) {
        if (cache.size <= CACHE_MAX_ENTRIES && cachedChars <= CACHE_MAX_CHARS) {
          break
        }
        cache.delete(oldest)
        cachedChars -= entry.chars
      }
      touchIdleTimer()
      return value
    }
  }
}

/** A module whose evaluation throws, so the error names the file (and line) in the guest and logs. */
function pluginErrorModule(
  relativePath: string,
  message: string,
  at?: { line: number; column: number }
): string {
  const where = at ? `${relativePath}:${at.line}:${at.column}` : relativePath
  return `throw new Error(${JSON.stringify(`${where}: ${message}`)})\n`
}

/** 1-based line and column of `offset`; transpiling keeps lines, so the line is the source's. */
function locate(code: string, offset: number): { line: number; column: number } {
  const before = code.slice(0, offset)
  const lineStart = before.lastIndexOf('\n') + 1
  return { line: before.split('\n').length, column: offset - lineStart + 1 }
}

export type PluginSourceModuleCompiler = (input: {
  relativePath: string
  bytes: Uint8Array
  exists: PluginFileExists
  resolveAlias?: PluginFileAliasResolver
}) => Promise<string>

/**
 * Turns a plugin's `.ts/.tsx/.mts/.jsx` file into the JavaScript module the guest runs: types and
 * JSX removed (lines are preserved, and an inline source map covers columns), and every relative
 * import pointed at an exact file. Transpiling runs off the main thread; results are cached here
 * by content, transpiler and options.
 */
export function createPluginSourceModuleCompiler(
  options: { transpile?: PluginSourceTranspile; transpilerId?: string } = {}
): PluginSourceModuleCompiler {
  let transpile = options.transpile
  const transpilerId = options.transpilerId ?? PLUGIN_SOURCE_TRANSPILER_ID
  const resultCache = createTranspileResultCache()
  const inFlight = new Map<string, Promise<PluginSourceTranspiled>>()

  const transpileCached = async (
    relativePath: string,
    bytes: Uint8Array
  ): Promise<PluginSourceTranspiled> => {
    const key = createHash('sha256')
      .update(JSON.stringify([transpilerId, relativePath, posix.extname(relativePath)]))
      .update('\0')
      .update(bytes)
      .digest('hex')
    const hit = resultCache.get(key)
    if (hit && performance.now() < hit.retryAt) {
      // Re-insert so the map's order stays least recently used first.
      resultCache.touch(key, hit)
      return hit.value
    }
    // Why shared: panels loading the same file at once wait on one transpile, not one each.
    const running = inFlight.get(key)
    if (running) {
      return running
    }
    // Why lazy: the worker starts only once a plugin frame loads a source module.
    transpile ??= createPluginSourceTranspileClient()
    const source = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8')
    const started = transpile(relativePath, source)
      .then((value) =>
        resultCache.remember(
          key,
          value,
          !value.ok && value.transient
            ? nextRetryDelayMs(hit?.retryDelayMs ?? 0, TRANSIENT_RETRY)
            : 0
        )
      )
      .finally(() => inFlight.delete(key))
    inFlight.set(key, started)
    return started
  }

  return async ({ relativePath, bytes, exists, resolveAlias }) => {
    if (bytes.byteLength > PLUGIN_SOURCE_MODULE_MAX_BYTES) {
      return pluginErrorModule(
        relativePath,
        `is ${bytes.byteLength} bytes; source modules are capped at ${PLUGIN_SOURCE_MODULE_MAX_BYTES} bytes`
      )
    }
    const transpiled = await transpileCached(relativePath, bytes)
    if (!transpiled.ok) {
      const failure = parsePluginTranspileFailure(relativePath, transpiled.message)
      return pluginErrorModule(relativePath, failure.message, failure.at)
    }
    let code = transpiled.code
    // Back to front, so earlier offsets stay valid as specifiers change length.
    for (const entry of transpiled.imports.toReversed()) {
      const resolution = await resolvePluginModuleSpecifier(
        relativePath,
        entry.specifier,
        exists,
        resolveAlias
      )
      if (resolution.kind === 'refuse') {
        // Located at the specifier's opening quote.
        return pluginErrorModule(
          relativePath,
          resolution.reason,
          locate(code, Math.max(0, entry.start - 1))
        )
      }
      if (resolution.kind === 'rewrite') {
        const quoted = code[entry.start - 1] === '"' || code[entry.start - 1] === "'"
        const replacement = quoted ? resolution.specifier : JSON.stringify(resolution.specifier)
        code = code.slice(0, entry.start) + replacement + code.slice(entry.end)
      }
    }
    // A hashbang must stay first; such a module just keeps Chromium's transpiled columns.
    return code.startsWith('#!') ? code : pluginSourceMapPrelude(transpiled.mappings) + code
  }
}
