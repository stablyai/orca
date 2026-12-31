import { getCompileCacheDir } from 'node:module'
import { dirname } from 'node:path'
import { INTERNAL_COMPILE_CACHE_SENTINEL } from '#shared/runtime/internal-compile-cache-env'

const GENERATE_COMPILE_CACHE_ENV = 'ORCA_GENERATE_COMPILE_CACHE'

type CompileCacheApi = {
  getCompileCacheDir?: () => string | undefined
}

const DEFAULT_COMPILE_CACHE_API: CompileCacheApi = {
  getCompileCacheDir
}

/**
 * Propagates Main's active Node compile-cache directory to heavy child/utility processes
 * so cold spawns and idle-reaped workers reuse V8 bytecode caches.
 * Respects operator-set `NODE_COMPILE_CACHE` and skips build-time cache generation.
 */
export function inheritedWorkerCompileCacheEnv(
  env: NodeJS.ProcessEnv = process.env,
  api: CompileCacheApi = DEFAULT_COMPILE_CACHE_API,
  portable = process.platform !== 'darwin'
): Record<string, string> {
  if (env.NODE_COMPILE_CACHE || env[GENERATE_COMPILE_CACHE_ENV]) {
    return {}
  }
  const activeDir = typeof api.getCompileCacheDir === 'function' ? api.getCompileCacheDir() : ''
  if (!activeDir) {
    return {}
  }
  const parentDir = dirname(activeDir)
  if (!parentDir || parentDir === activeDir) {
    return {}
  }
  return {
    NODE_COMPILE_CACHE: parentDir,
    ...(portable ? { NODE_COMPILE_CACHE_PORTABLE: '1' } : {}),
    [INTERNAL_COMPILE_CACHE_SENTINEL]: '1'
  }
}

/** Optional `{ env }` spread for `utilityProcess.fork()` so callers omit `env` when cache is inactive. */
export function withInheritedWorkerCompileCacheEnv(
  env: NodeJS.ProcessEnv = process.env,
  options?: { portable: boolean }
): { env: NodeJS.ProcessEnv } | Record<string, never> {
  const extra = inheritedWorkerCompileCacheEnv(env, DEFAULT_COMPILE_CACHE_API, options?.portable)
  return Object.keys(extra).length > 0 ? { env: { ...env, ...extra } } : {}
}
