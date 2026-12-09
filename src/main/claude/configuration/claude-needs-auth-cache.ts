// Claude Code skips an HTTP server for a while when this cache names it, keyed by name alone, so an
// entry left by some other same-named server hides one Orca delivers with its own credentials.
import { randomUUID } from 'node:crypto'
import { chmod, lstat, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { runKeyedSerializedOperation } from '../../../shared/concurrency/keyed-serialized-operations'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { renameFileWithWindowsRetryAsync } from '../../../shared/file-write/windows-retry-file-operations'
import { parseJsonWithoutByteOrderMark } from '../../../shared/text/byte-order-mark'
import { fileIdentityKey } from '../../filesystem/file-identity-key'

const ATTEMPTS = 3
const MAX_CACHE_BYTES = 1024 * 1024
const cacheQueues = new Map<string, Promise<void>>()

async function resolveCacheFile(cachePath: string): Promise<{ path: string; mode: number } | null> {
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
  return { path, mode: stats.mode & 0o777 }
}

async function replaceIfUnchanged(
  target: string,
  expected: string,
  contents: string,
  mode: number
): Promise<boolean> {
  const tmpPath = `${target}.${process.pid}.${randomUUID()}.tmp`
  try {
    await writeFile(tmpPath, contents, {
      encoding: 'utf8',
      mode: process.platform === 'win32' ? undefined : mode,
      flag: 'wx'
    })
    if (process.platform !== 'win32') {
      await chmod(tmpPath, mode)
    }
    return await renameFileWithWindowsRetryAsync(tmpPath, target, async () => {
      try {
        return (await readFile(target, 'utf8')) === expected
      } catch {
        return false
      }
    })
  } finally {
    await rm(tmpPath, { force: true }).catch(() => {})
  }
}

/** Drops `names` from the needs-auth cache in Claude config dir `configDir`, keeping every other entry. */
export async function forgetClaudeNeedsAuth(
  configDir: string,
  names: Iterable<string>
): Promise<void> {
  const wanted = new Set(names)
  if (!configDir || wanted.size === 0) {
    return
  }
  const cachePath = join(configDir, 'mcp-needs-auth-cache.json')
  try {
    const resolved = await resolveCacheFile(cachePath)
    if (!resolved) {
      return
    }
    const key = fileIdentityKey(resolved.path)
    const waited = cacheQueues.has(key)
    await runKeyedSerializedOperation(cacheQueues, key, async () => {
      for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
        const current = attempt === 0 && !waited ? resolved : await resolveCacheFile(cachePath)
        if (!current) {
          return
        }
        const text = await readFile(current.path, 'utf8')
        const cache: unknown = parseJsonWithoutByteOrderMark(text)
        if (typeof cache !== 'object' || cache === null || Array.isArray(cache)) {
          return
        }
        const entries = Object.entries(cache)
        const kept = entries.filter(([name]) => !wanted.has(name))
        if (kept.length === entries.length) {
          return
        }
        if (
          await replaceIfUnchanged(
            current.path,
            text,
            JSON.stringify(Object.fromEntries(kept)),
            current.mode
          )
        ) {
          return
        }
      }
    })
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      console.warn('[mcp-servers] could not clear Claude’s needs-auth cache', error)
    }
  }
}
