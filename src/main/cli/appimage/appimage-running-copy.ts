import { chmod, lstat, realpath } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { withTimeout } from '../../../shared/concurrency/promise-timeout-fallback'
import { withAppImageRegistrationLock } from './appimage-registration-lock'
import { leaseAppImageGenerationForCurrentProcess } from './appimage-generation-lease'

export const APPIMAGE_COPY_DAEMON_WAIT_MS = 8_000

let registration: { ready: Promise<string | undefined>; deadline: number } | undefined

async function privateRoot(root: string): Promise<string | undefined> {
  const cache = await realpath(dirname(dirname(root)))
  const namespace = join(cache, basename(dirname(root)))
  const dir = join(namespace, basename(root))
  const uid = process.getuid?.()
  if (uid !== undefined) {
    const cacheEntry = await lstat(cache)
    // Tighten a pre-existing umask-0002 cache root before trusting its owner-only contents.
    if (cacheEntry.isDirectory() && cacheEntry.uid === uid && (cacheEntry.mode & 0o077) !== 0) {
      await chmod(cache, 0o700).catch(() => {})
    }
  }
  const dirs = await Promise.all([cache, namespace, dir].map((path) => lstat(path)))
  const cacheParents = new Set([dirname(cache), dirname(dirname(cache))])
  // A shared parent can replace the cache even if its own permissions are private.
  for (let parent = dirname(cache); ; parent = dirname(parent)) {
    let entry = await lstat(parent)
    if (!entry.isDirectory() || (entry.uid !== 0 && entry.uid !== uid)) {
      return undefined
    }
    if ((entry.mode & 0o022) !== 0 && (entry.mode & 0o1000) === 0) {
      const ownedCacheParent =
        entry.uid === uid && (entry.mode & 0o002) === 0 && cacheParents.has(parent)
      if (!ownedCacheParent) {
        return undefined
      }
      await chmod(parent, entry.mode & 0o7777 & ~0o020).catch(() => {})
      entry = await lstat(parent)
      if (
        !entry.isDirectory() ||
        entry.uid !== uid ||
        ((entry.mode & 0o022) !== 0 && (entry.mode & 0o1000) === 0)
      ) {
        return undefined
      }
    }
    if (parent === dirname(parent)) {
      break
    }
  }
  // With umask 0002, subdirectories inside our private cache can be group-writable.
  const privateCache = (dirs[0].mode & 0o077) === 0
  for (const entry of dirs) {
    if (
      !entry.isDirectory() ||
      entry.uid !== uid ||
      (entry.mode & (privateCache ? 0o002 : 0o022)) !== 0
    ) {
      return undefined
    }
  }
  return dir
}

async function register(root: string, extraction?: Promise<boolean>): Promise<string | undefined> {
  if (extraction && !(await extraction)) {
    return undefined
  }
  const dir = await privateRoot(root)
  if (!dir) {
    return undefined
  }
  return withAppImageRegistrationLock(dirname(dirname(dir)), async () => {
    // A pruner may have reclaimed the root while we waited for its lock.
    if (!(await privateRoot(dir))) {
      return undefined
    }
    const lease = await leaseAppImageGenerationForCurrentProcess({
      execPath: join(dir, 'orca-ide')
    })
    return lease ? dir : undefined
  })
}

// Reopening APPIMAGE after an update can select a different build.
export function rememberRunningAppImageCopy(
  root: string,
  extraction?: Promise<boolean>
): Promise<string | undefined> {
  registration = {
    ready: register(root, extraction).catch(() => undefined),
    deadline: performance.now() + APPIMAGE_COPY_DAEMON_WAIT_MS
  }
  return registration.ready
}

export async function runningAppImageCopy(): Promise<string | undefined> {
  if (!registration) {
    return undefined
  }
  // All launches share the startup wait. A late lease still helps subsequent launches.
  const { ready, deadline } = registration
  const dir = await withTimeout(ready, Math.max(0, deadline - performance.now()), undefined)
  return dir && privateRoot(dir)
}
