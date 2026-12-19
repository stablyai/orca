// Claude Code skips an HTTP server for a while when this cache names it, keyed by name alone, so an
// entry left by some other same-named server hides one Orca delivers with its own credentials.
import { randomUUID } from 'node:crypto'
import type { Stats } from 'node:fs'
import { chmod, lstat, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { BoundedMap } from '../../../shared/collections/bounded-map'
import { runKeyedSerializedOperation } from '../../../shared/concurrency/keyed-serialized-operations'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { renameFileWithWindowsRetryAsync } from '../../../shared/file-write/windows-retry-file-operations'
import { parseJsonWithoutByteOrderMark } from '../../../shared/text/byte-order-mark'
import { fileIdentityKey } from '../../filesystem/file-identity-key'

const ATTEMPTS = 3
const MAX_CACHE_BYTES = 1024 * 1024
const CACHE_IO_TIMEOUT_MS = 5_000
const RACILY_CLEAN_WINDOW_MS = 2_000
const MAX_SNAPSHOT_ENTRIES = 64
const MAX_SNAPSHOT_KEYS = 512
const MAX_ACTIVE_DIRS = 64

type CacheSnapshot = {
  dev: number
  ino: number
  size: number
  mtimeMs: number
  ctimeMs: number
  keys: ReadonlySet<string>
}

type ResolvedCacheFile = {
  path: string
  mode: number
  stats: Stats
}

const cacheQueues = new Map<string, Promise<void>>()
const dirQueues = new Map<string, Promise<void>>()
const queuedBatches = new Map<string, { wanted: Set<string>; done: Promise<void> }>()
const cleanSnapshots = new BoundedMap<string, CacheSnapshot>({ maxEntries: MAX_SNAPSHOT_ENTRIES })

function canReuseCleanSnapshot(
  snapshot: CacheSnapshot,
  stats: Stats,
  wanted: ReadonlySet<string>
): boolean {
  if (
    snapshot.dev !== stats.dev ||
    snapshot.ino !== stats.ino ||
    snapshot.size !== stats.size ||
    snapshot.mtimeMs !== stats.mtimeMs ||
    snapshot.ctimeMs !== stats.ctimeMs
  ) {
    return false
  }
  for (const name of wanted) {
    if (snapshot.keys.has(name)) {
      return false
    }
  }
  return true
}

function snapshotOf(stats: Stats, entries: readonly [string, unknown][]): CacheSnapshot | null {
  // Refuse to cache recently modified files so same-tick/same-size overwrites are never missed.
  if (Date.now() - stats.mtimeMs < RACILY_CLEAN_WINDOW_MS || entries.length > MAX_SNAPSHOT_KEYS) {
    return null
  }
  return {
    dev: stats.dev,
    ino: stats.ino,
    size: stats.size,
    mtimeMs: stats.mtimeMs,
    ctimeMs: stats.ctimeMs,
    keys: new Set(entries.map(([name]) => name))
  }
}

async function resolveCacheFile(cachePath: string): Promise<ResolvedCacheFile | null> {
  const entry = await lstat(cachePath)
  // Resolve directory and file symlinks so alias paths share one queue and links stay intact.
  const path = entry.isSymbolicLink()
    ? await realpath(cachePath)
    : await realpath(cachePath).catch((error: unknown) => {
        if (isDefinitiveAbsence(error)) {
          throw error
        }
        return cachePath
      })
  const stats = entry.isSymbolicLink() ? await stat(path) : entry
  if (!stats.isFile() || stats.size > MAX_CACHE_BYTES) {
    return null
  }
  return { path, mode: stats.mode & 0o777, stats }
}

async function replaceIfUnchanged(
  target: string,
  expected: string,
  contents: string,
  mode: number,
  signal: AbortSignal
): Promise<boolean> {
  const tmpPath = `${target}.${process.pid}.${randomUUID()}.tmp`
  try {
    await writeFile(tmpPath, contents, {
      encoding: 'utf8',
      mode: process.platform === 'win32' ? undefined : mode,
      flag: 'wx',
      signal
    })
    if (process.platform !== 'win32') {
      await chmod(tmpPath, mode)
    }
    return await renameFileWithWindowsRetryAsync(
      tmpPath,
      target,
      async () => {
        try {
          return (await readFile(target, { encoding: 'utf8', signal })) === expected
        } catch {
          return false
        }
      },
      { signal }
    )
  } finally {
    await rm(tmpPath, { force: true }).catch(() => {})
  }
}

async function pruneNeedsAuthFile(configDir: string, wanted: ReadonlySet<string>): Promise<void> {
  const cachePath = join(configDir, 'mcp-needs-auth-cache.json')
  try {
    const resolved = await resolveCacheFile(cachePath)
    if (!resolved) {
      return
    }
    const key = fileIdentityKey(resolved.path)
    const cachedBeforeQueue = cleanSnapshots.get(key)
    if (cachedBeforeQueue && canReuseCleanSnapshot(cachedBeforeQueue, resolved.stats, wanted)) {
      return
    }
    const waited = cacheQueues.has(key)
    await runKeyedSerializedOperation(cacheQueues, key, async () => {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), CACHE_IO_TIMEOUT_MS)
      timer.unref?.()
      try {
        for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
          const current = attempt === 0 && !waited ? resolved : await resolveCacheFile(cachePath)
          if (!current) {
            return
          }
          const currentKey = fileIdentityKey(current.path)
          if (attempt > 0 || waited) {
            const cached = cleanSnapshots.get(currentKey)
            if (cached && canReuseCleanSnapshot(cached, current.stats, wanted)) {
              return
            }
          }
          const text = await readFile(current.path, { encoding: 'utf8', signal: controller.signal })
          const cache: unknown = parseJsonWithoutByteOrderMark(text)
          if (typeof cache !== 'object' || cache === null || Array.isArray(cache)) {
            return
          }
          const entries = Object.entries(cache)
          const kept = entries.filter(([name]) => !wanted.has(name))
          if (kept.length === entries.length) {
            const snapshot = snapshotOf(current.stats, entries)
            if (snapshot) {
              cleanSnapshots.set(currentKey, snapshot)
            }
            return
          }
          cleanSnapshots.delete(currentKey)
          if (
            await replaceIfUnchanged(
              current.path,
              text,
              JSON.stringify(Object.fromEntries(kept)),
              current.mode,
              controller.signal
            )
          ) {
            return
          }
          if (controller.signal.aborted) {
            return
          }
        }
      } finally {
        clearTimeout(timer)
      }
    })
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      cleanSnapshots.delete(fileIdentityKey(cachePath))
      return
    }
    console.warn('[mcp-servers] could not clear Claude’s needs-auth cache', error)
  }
}

/** Drops `names` from the needs-auth cache in Claude config dir `configDir`, coalescing bursts per dir. */
export function forgetClaudeNeedsAuth(configDir: string, names: Iterable<string>): Promise<void> {
  if (!configDir) {
    return Promise.resolve()
  }
  const dirKey = fileIdentityKey(configDir)
  let batch = queuedBatches.get(dirKey)
  if (!batch) {
    const wanted = new Set<string>()
    for (const name of names) {
      if (name) {
        wanted.add(name)
      }
    }
    if (wanted.size === 0 || dirQueues.size >= MAX_ACTIVE_DIRS) {
      return Promise.resolve()
    }
    batch = {
      wanted,
      done: runKeyedSerializedOperation(dirQueues, dirKey, async () => {
        queuedBatches.delete(dirKey)
        await pruneNeedsAuthFile(configDir, wanted)
      })
    }
    queuedBatches.set(dirKey, batch)
    return batch.done
  }
  for (const name of names) {
    if (name) {
      batch.wanted.add(name)
    }
  }
  return batch.done
}
