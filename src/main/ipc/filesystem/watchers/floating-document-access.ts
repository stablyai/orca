import { PrioritySemaphore } from '../../../../shared/concurrency/priority-semaphore'
import { lstat, realpath, stat } from 'node:fs/promises'
import { parse } from 'node:path'
import { isPathAbsentError } from '../../../filesystem/local-file-io/filesystem-path-containment'
import { findSymlinkBelowRoot } from '../../../filesystem/local-file-io/filesystem-symlink-ancestor'
import type { subscribeViaWatcherProcess } from '../watcher-process/parcel-watcher-process'
import { isDeviceNamespacePath, isNetworkSharePath } from '../access/automatic-load-path-text'
import { isWslUncPath } from '../../../../shared/file-access/wsl-paths'

export function isLocalDocumentPath(path: string): boolean {
  return !isDeviceNamespacePath(path) && !isNetworkSharePath(path) && !isWslUncPath(path)
}

// Check junctions before resolving a Windows path so a local spelling cannot opt into a share.
export async function localDocumentDirectory(dir: string): Promise<string | null> {
  if (process.platform !== 'win32') {
    return dir
  }
  if (await findSymlinkBelowRoot(parse(dir).root, dir, 'first')) {
    return null
  }
  const canonical = await realpath(dir)
  return isLocalDocumentPath(canonical) ? canonical : null
}

export async function isWatchableDocument(path: string): Promise<boolean> {
  try {
    const info = await (process.platform === 'win32' ? lstat(path) : stat(path))
    return info.isFile()
  } catch (error) {
    // Keep the parent watch while an editor is between deletion and replacement.
    if (isPathAbsentError(error)) {
      return true
    }
    throw error
  }
}

export const subscribeLocalDirectory: typeof subscribeViaWatcherProcess = async (
  dir,
  callback,
  opts,
  hooks
) => {
  const { subscribeViaWatcherProcess } = await import('../watcher-process/parcel-watcher-process')
  return subscribeViaWatcherProcess(dir, callback, opts, {
    ...hooks,
    ...(process.platform === 'win32' ? { acceptResolvedRoot: isLocalDocumentPath } : {})
  })
}

// Bound probes and registrations together across senders, including after a watcher restart.
const operations = new PrioritySemaphore(4)

export async function withDocumentWatchSlot(
  signal: AbortSignal,
  run: () => Promise<void>
): Promise<void> {
  const release = await operations.acquire(0, signal)
  try {
    if (!signal.aborted) {
      await run()
    }
  } finally {
    release()
  }
}

export function localDocumentNotifier(
  dir: string,
  root: string,
  signal: AbortSignal,
  notify: (paths: string[]) => void,
  onError: () => void
): (paths: string[]) => void {
  if (process.platform !== 'win32') {
    return notify
  }
  // A junction can replace a directory while the old watch still has events in flight.
  const pending = new Set<string>()
  let running = false
  async function flush(): Promise<void> {
    const batch = [...pending]
    pending.clear()
    if ((await localDocumentDirectory(dir)) !== root || signal.aborted) {
      return
    }
    const safe: string[] = []
    for (const file of batch) {
      if (signal.aborted) {
        return
      }
      if (await isWatchableDocument(file)) {
        safe.push(file)
      }
    }
    if (safe.length && !signal.aborted) {
      notify(safe)
    }
  }
  function submit(paths: string[]): void {
    if (signal.aborted) {
      return
    }
    for (const path of paths) {
      pending.add(path)
    }
    if (!running && pending.size) {
      running = true
      void withDocumentWatchSlot(signal, flush)
        .catch(onError)
        .finally(() => {
          running = false
          if (pending.size) {
            submit([])
          }
        })
    }
  }
  return submit
}
