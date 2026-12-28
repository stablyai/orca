import { hash } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, utimesSync } from 'node:fs'
import { join } from 'node:path'
import { sharedCacheDirectory } from '../../static-analysis/clone-result-cache/clone-result-cache.mjs'

// A run that started under an older policy may still be reading its directory.
const STALE_AFTER_MS = 30 * 60_000
// Other worktrees may sit on an older policy for days.
const SHARED_STALE_AFTER_MS = 2 * 24 * 60 * 60_000
const SHARED_MODULE_CACHE_NAME = 'vitest-modules-v1'

export function localModuleCacheParent(root) {
  return join(root, 'node_modules', '.cache', 'orca-vitest-modules')
}

/** Retire directories from earlier policies so one worktree holds a single cache. */
export function pruneLocalModuleCaches(
  parent,
  keep,
  now = Date.now(),
  staleAfterMs = STALE_AFTER_MS
) {
  let names
  try {
    names = readdirSync(parent)
  } catch {
    return
  }
  for (const name of names) {
    const path = join(parent, name)
    try {
      if (name !== keep && now - statSync(path).mtimeMs > staleAfterMs) {
        rmSync(path, { recursive: true, force: true, maxRetries: 3 })
      }
    } catch {}
  }
}

/** The clone's cache for this policy and installed packages, or null outside a normal clone. */
function sharedModuleCache(root, key) {
  try {
    const parent = sharedCacheDirectory(root, SHARED_MODULE_CACHE_NAME, 'ORCA_SHARED_MODULE_CACHE')
    const installed = readFileSync(join(root, 'node_modules', '.pnpm', 'lock.yaml'))
    return parent && { parent, key: `${key}-${hash('sha256', installed).slice(0, 12)}` }
  } catch {
    return null
  }
}

/**
 * Persist Vitest transforms between local runs. The policy hash covers what Vitest's
 * per-module key misses (lockfile, tsconfig, package resolution, runner scripts), so any such
 * change starts a fresh directory. Worktrees of one clone share it. CI keeps its own shard-keyed cache.
 */
export async function localModuleCacheEnv(root, env = process.env) {
  if (env.CI || env.ORCA_UNIT_MODULE_CACHE_PATH || env.ORCA_LOCAL_MODULE_CACHE === '0') {
    return {}
  }
  const local = localModuleCacheParent(root)
  // Lazy: the policy hash loads TypeScript sources that reclaim, which only needs the parent, avoids.
  const { moduleCachePolicyHash } = await import('../../ci/unit-cache/ci-unit-module-cache.mjs')
  const policyHash = await moduleCachePolicyHash(root, { excludeRootScripts: true })
  const policy = `${policyHash.slice(0, 16)}-node${process.versions.node}`
  const shared = sharedModuleCache(root, policy)
  const { parent, key } = shared ?? { parent: local, key: policy }
  pruneLocalModuleCaches(local, shared ? null : key)
  if (shared) {
    pruneLocalModuleCaches(parent, key, Date.now(), SHARED_STALE_AFTER_MS)
  }
  const path = join(parent, key)
  // Reclaim (reclaim-vitest-module-caches.mjs) reads this mtime as the last run.
  mkdirSync(path, { recursive: true })
  const now = new Date()
  utimesSync(path, now, now)
  return {
    ORCA_UNIT_MODULE_CACHE_PATH: path,
    ORCA_UNIT_MODULE_CACHE_SHARED: shared ? '1' : ''
  }
}
