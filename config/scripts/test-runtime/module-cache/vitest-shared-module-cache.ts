import { hash } from 'node:crypto'
import { dirname, join, resolve } from 'node:path'
import { normalizePath } from 'vite'

const ROOT = '<root>'
// Dev JSX embeds the file's absolute path, so these stay per worktree.
const EMBEDS_PATH = /\.[jt]sx(?:\?|$)/
type ExtraKey = (id: string, source: string) => string
const patched = new WeakMap<ModuleCache, { root: string; keys: WeakMap<object, ExtraKey> }>()

type CacheEnvironment = {
  name: string
  config: {
    root: string
    base: string
    mode: string
    consumer: string
    resolve: unknown
    cacheDir: string
    configFileDependencies: string[]
    plugins: readonly { name: string }[]
  }
  depsOptimizer?: { metadata: { browserHash: string } }
}
type CachedModule = { id: string; file: string | null; code: string }
type ModuleCache = {
  version: string
  generateCachePath(
    config: { css: unknown; injectCjsGlobals: unknown },
    environment: CacheEnvironment,
    id: string,
    source: string
  ): string | null
  getCachedModule(path: string): Promise<CachedModule | undefined>
  saveCachedModule(path: string, fetched: Partial<CachedModule>, ...rest: unknown[]): Promise<void>
  saveMemoryCache(environment: CacheEnvironment, id: string, path: string | null): void
  ensureCacheIntegrity(): Promise<void>
}

function hasModuleCache(value: unknown): value is { _modules: ModuleCache } {
  return (
    typeof value === 'object' &&
    value !== null &&
    '_modules' in value &&
    typeof value._modules === 'object' &&
    value._modules !== null &&
    ['generateCachePath', 'getCachedModule', 'saveCachedModule', 'saveMemoryCache'].every(
      (method) => method in Object(value._modules)
    )
  )
}

/**
 * Lets every worktree of a clone read one transform cache. Vitest keys entries by absolute path and stores the
 * path in each; this makes both relative to the root. `extraKey` is whatever else decides a module's transform.
 */
export function shareModuleCacheAcrossRoots(
  vitest: { cache: unknown },
  projectConfig: object,
  root: string,
  extraKey: ExtraKey
): boolean {
  // Without the adapter Vitest's own absolute-path keys apply: nothing is shared, nothing is wrong.
  if (!hasModuleCache(vitest.cache)) {
    return false
  }
  const cache = vitest.cache._modules
  const existing = patched.get(cache)
  if (existing) {
    // Stored paths can only be reattached to one root. Other roots keep Vitest's native key.
    if (existing.root !== root) {
      return false
    }
    existing.keys.set(projectConfig, extraKey)
    return true
  }
  const keys = new WeakMap<object, ExtraKey>([[projectConfig, extraKey]])
  patched.set(cache, { root, keys })
  const viteRoot = normalizePath(root)
  const nativeRoot = resolve(root)
  const detach = (text: string) => text.replaceAll(viteRoot, ROOT).replaceAll(nativeRoot, ROOT)
  const attach = (text: string) =>
    text.startsWith(ROOT) ? viteRoot + text.slice(ROOT.length) : text

  const environmentKeys = new WeakMap<CacheEnvironment, string>()
  const environmentKey = (
    { css, injectCjsGlobals }: { css: unknown; injectCjsGlobals: unknown },
    environment: CacheEnvironment
  ) => {
    let key = environmentKeys.get(environment)
    if (key === undefined) {
      const { base, mode, consumer, resolve: resolution, plugins } = environment.config
      // The directory name already covers the config files' contents.
      const serialized = JSON.stringify(
        [
          cache.version,
          process.env.NODE_ENV,
          environment.name,
          { base, mode, consumer, resolution, css, injectCjsGlobals },
          plugins.map(({ name }) => name)
        ],
        (_, value) =>
          typeof value === 'function' || value instanceof RegExp
            ? detach(value.toString())
            : typeof value === 'string'
              ? detach(value)
              : value
      )
      key = hash('sha1', serialized)
      environmentKeys.set(environment, key)
    }
    return `${key}${environment.depsOptimizer?.metadata.browserHash ?? ''}`
  }

  const { generateCachePath, getCachedModule, saveCachedModule } = cache
  cache.generateCachePath = function (config, environment, id, source) {
    const path = generateCachePath.call(this, config, environment, id, source)
    const projectKey = keys.get(config)
    if (path === null || !projectKey) {
      return path
    }
    let shared: string | null = null
    try {
      const key = [
        EMBEDS_PATH.test(id) ? id : detach(id),
        environmentKey(config, environment),
        projectKey(id, source),
        source
      ]
      shared = join(dirname(path), hash('sha1', JSON.stringify(key)))
      return shared
    } finally {
      // Vitest already saved its own path. Clear it if shared key generation fails.
      this.saveMemoryCache(environment, id, shared)
    }
  }
  cache.getCachedModule = async function (path) {
    const found = await getCachedModule.call(this, path)
    return found && { ...found, id: attach(found.id), file: found.file && attach(found.file) }
  }
  cache.saveCachedModule = async function (path, fetched, ...rest) {
    const { id, file, code } = fetched
    if (code !== undefined && !EMBEDS_PATH.test(id ?? '') && detach(code) !== code) {
      // Vitest serves a module it could not save inline.
      throw new Error(`${id} embeds its worktree's path`)
    }
    const relocatable = { ...fetched, id: id && detach(id), file: file && detach(file) }
    await saveCachedModule.call(this, path, relocatable, ...rest)
  }
  // Vitest clears the cache when the installed lockfile changes; that lockfile names this directory instead.
  cache.ensureCacheIntegrity = async () => {}
  return true
}
