import { getCompileCacheDir } from 'node:module'
import { dirname } from 'node:path'

export const INTERNAL_COMPILE_CACHE_SENTINEL = 'ORCA_INTERNAL_COMPILE_CACHE'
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
  platform: NodeJS.Platform = process.platform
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
    ...(platform !== 'darwin' ? { NODE_COMPILE_CACHE_PORTABLE: '1' } : {}),
    [INTERNAL_COMPILE_CACHE_SENTINEL]: '1'
  }
}

/** Optional `{ env }` spread for `utilityProcess.fork()` so callers omit `env` when cache is inactive. */
export function withInheritedWorkerCompileCacheEnv(
  env: NodeJS.ProcessEnv = process.env
): { env: NodeJS.ProcessEnv } | Record<string, never> {
  const extra = inheritedWorkerCompileCacheEnv(env)
  return Object.keys(extra).length > 0 ? { env: { ...env, ...extra } } : {}
}

/**
 * Clears Orca-injected compile-cache env vars after Node's C++ bootstrap has already
 * activated the cache for this process, preventing grandchildren (shells, git, CLIs) from inheriting it.
 */
export function stripInternalCompileCacheEnv(env: NodeJS.ProcessEnv = process.env): void {
  if (env[INTERNAL_COMPILE_CACHE_SENTINEL] !== '1') {
    return
  }
  delete env[INTERNAL_COMPILE_CACHE_SENTINEL]
  delete env.NODE_COMPILE_CACHE
  delete env.NODE_COMPILE_CACHE_PORTABLE
}
