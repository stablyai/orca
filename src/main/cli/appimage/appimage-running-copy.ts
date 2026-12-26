import type { Stats } from 'node:fs'
import { lstat, realpath } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { withTimeout } from '../../../shared/concurrency/promise-timeout-fallback'
import { errorMessage } from '../../../shared/errors/error-message'
import { findGroupWriteRisk, tightenGroupWritableCache } from './appimage-group-write-risk'
import { withAppImageRegistrationLock } from './appimage-registration-lock'
import { leaseAppImageGenerationForCurrentProcess } from './appimage-generation-lease'
import { setRunningAppImageGenerationRoot } from './appimage-running-generation'

export const APPIMAGE_COPY_DAEMON_WAIT_MS = 8_000

let registration: { ready: Promise<string | undefined>; deadline: number } | undefined

let loggedRejection = false

function untrustedDirectory(path: string, entry: Stats): Error {
  const mode = (entry.mode & 0o7777).toString(8)
  return new Error(`${path} is not a private directory (mode ${mode}, owner ${entry.uid})`)
}

async function requirePrivateRoot(root: string): Promise<string> {
  const cache = await realpath(dirname(dirname(root)))
  const namespace = join(cache, basename(dirname(root)))
  const dir = join(namespace, basename(root))
  const uid = process.getuid?.()
  const groupWritable: string[] = []
  // A shared parent can replace the cache even if its own permissions are private.
  for (let parent = dirname(cache); ; parent = dirname(parent)) {
    const entry = await lstat(parent)
    const sticky = (entry.mode & 0o1000) !== 0
    if (
      !entry.isDirectory() ||
      (entry.uid !== 0 && entry.uid !== uid) ||
      ((entry.mode & 0o002) !== 0 && !sticky)
    ) {
      throw untrustedDirectory(parent, entry)
    }
    if ((entry.mode & 0o020) !== 0 && !sticky) {
      groupWritable.push(parent)
    }
    if (parent === dirname(parent)) {
      break
    }
  }
  const risk =
    ((await lstat(cache)).mode & 0o022) !== 0
      ? await tightenGroupWritableCache(cache, groupWritable)
      : await findGroupWriteRisk(groupWritable)
  if (risk) {
    throw new Error(risk)
  }
  const paths = [cache, namespace, dir]
  const dirs = await Promise.all(paths.map((path) => lstat(path)))
  // With umask 0002, subdirectories inside our private cache can be group-writable.
  const privateCache = (dirs[0].mode & 0o077) === 0
  for (const [index, entry] of dirs.entries()) {
    if (
      !entry.isDirectory() ||
      entry.uid !== uid ||
      (entry.mode & (privateCache ? 0o002 : 0o022)) !== 0
    ) {
      throw untrustedDirectory(paths[index], entry)
    }
  }
  return dir
}

async function privateRoot(root: string): Promise<string | undefined> {
  try {
    return await requirePrivateRoot(root)
  } catch (error) {
    if (!loggedRejection) {
      loggedRejection = true
      console.warn(`[appimage-copy] Not reusing the extracted copy: ${errorMessage(error)}`)
    }
    return undefined
  }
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
  setRunningAppImageGenerationRoot(root)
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
