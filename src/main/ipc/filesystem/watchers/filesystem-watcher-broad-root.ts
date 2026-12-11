import { watch, type FSWatcher } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { homedir, userInfo } from 'node:os'
import { join, posix, resolve, win32 } from 'node:path'
import type { WatcherProcessEvent } from '../watcher-process/parcel-watcher-process-protocol'
import type { WatcherProcessSubscription } from '../watcher-process/parcel-watcher-process-subscription'

type BroadWatchRootDeps = {
  platform?: NodeJS.Platform
  homes?: readonly string[]
  realpath?: (candidate: string) => Promise<string>
}

function defaultHostHomes(): string[] {
  const homes: string[] = []
  for (const read of [() => homedir(), () => userInfo().homedir]) {
    try {
      const value = read()
      if (value) {
        homes.push(value)
      }
    } catch {
      // Unmapped accounts may have only HOME or no passwd entry.
    }
  }
  return homes
}

function normalizeForPlatform(candidate: string, platform: NodeJS.Platform): string {
  const pathImpl = platform === 'win32' ? win32 : posix
  const resolved = pathImpl.resolve(candidate)
  return platform === 'win32' || platform === 'darwin' ? resolved.toLowerCase() : resolved
}

function isSameOrAncestor(root: string, target: string, platform: NodeJS.Platform): boolean {
  const pathImpl = platform === 'win32' ? win32 : posix
  const rel = pathImpl.relative(root, target)
  if (rel === '') {
    return true
  }
  const sep = pathImpl.sep
  const leavesRoot = rel === '..' || rel.startsWith(`..${sep}`)
  return !leavesRoot && !pathImpl.isAbsolute(rel)
}

function isFilesystemRoot(candidate: string, platform: NodeJS.Platform): boolean {
  const pathImpl = platform === 'win32' ? win32 : posix
  const resolved = pathImpl.resolve(candidate)
  return pathImpl.parse(resolved).root === resolved
}

async function resolveCanonicalOrNormalized(
  candidate: string,
  platform: NodeJS.Platform,
  resolveRealpath: (p: string) => Promise<string>
): Promise<string> {
  try {
    return normalizeForPlatform(await resolveRealpath(candidate), platform)
  } catch {
    return normalizeForPlatform(candidate, platform)
  }
}

/**
 * True when `rootPath` is a filesystem root, a user home directory, or an ancestor of one.
 * Recursive native watches on these roots crawl every repo, cache, and toolchain under `~`,
 * exhausting Linux inotify watches and pinning hundreds of MB in the watcher process.
 */
export async function isBroadUnboundedWatchRoot(
  rootPath: string,
  deps: BroadWatchRootDeps = {}
): Promise<boolean> {
  const platform = deps.platform ?? process.platform
  const resolveRealpath = deps.realpath ?? realpath
  const canonicalRoot = await resolveCanonicalOrNormalized(rootPath, platform, resolveRealpath)
  if (isFilesystemRoot(canonicalRoot, platform)) {
    return true
  }
  const homes = deps.homes ?? defaultHostHomes()
  for (const home of homes) {
    if (!home) {
      continue
    }
    const canonicalHome = await resolveCanonicalOrNormalized(home, platform, resolveRealpath)
    if (isSameOrAncestor(canonicalRoot, canonicalHome, platform)) {
      return true
    }
  }
  return false
}

/** Lightweight single-directory `fs.watch` for broad roots (`~`, `/`, `C:\`) without recursive crawling. */
export function subscribeNonRecursiveBroadRootWatch(
  rootPath: string,
  callback: (err: Error | null, events: WatcherProcessEvent[]) => void,
  signal?: AbortSignal
): WatcherProcessSubscription {
  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError')
  }
  let closed = false
  let watcher: FSWatcher | null = null
  const close = (): void => {
    if (closed) {
      return
    }
    closed = true
    signal?.removeEventListener('abort', onAbort)
    try {
      watcher?.close()
    } catch {
      // Watcher may already be closed after an error.
    }
    watcher = null
  }
  const onAbort = (): void => {
    close()
  }
  signal?.addEventListener('abort', onAbort, { once: true })

  try {
    watcher = watch(rootPath, { persistent: false }, (eventType, filename) => {
      if (closed) {
        return
      }
      const path = filename ? join(rootPath, filename) : resolve(rootPath)
      const type: WatcherProcessEvent['type'] = eventType === 'rename' ? 'create' : 'update'
      callback(null, [{ type, path }])
    })
    watcher.on('error', (err) => {
      if (closed) {
        return
      }
      close()
      callback(err instanceof Error ? err : new Error(String(err)), [])
    })
  } catch (err) {
    close()
    throw err
  }

  return {
    unsubscribe: async () => {
      close()
    }
  }
}
