import { PrioritySemaphore } from '../../../../shared/concurrency/priority-semaphore'
import { lstat, stat } from 'node:fs/promises'
import { isPathAbsentError } from '../../../filesystem/local-file-io/filesystem-path-containment'
import type { subscribeViaWatcherProcess } from '../watcher-process/parcel-watcher-process'
import { localDocumentDirectory } from '../access/local-document-directory'
import { fileStatSignature } from '../../../filesystem/file-stat-signature'

export async function documentStamp(path: string): Promise<string | null> {
  try {
    const read = process.platform === 'win32' ? lstat : stat
    const info = await read(path, { bigint: true })
    return info.isFile() ? fileStatSignature(info) : null
  } catch (error) {
    // Keep the parent watch while an editor is between deletion and replacement.
    if (isPathAbsentError(error)) {
      return 'missing'
    }
    throw error
  }
}

export async function changedWindowsDocuments(
  dir: string,
  root: string,
  files: string[],
  stamps: Map<string, string>,
  signal: AbortSignal
): Promise<string[]> {
  const changes = new Map<string, string>()
  for (const file of files) {
    if (signal.aborted) {
      return []
    }
    const stamp = await documentStamp(file).catch(() => undefined)
    if (stamp === null) {
      stamps.delete(file)
    } else if (stamp !== undefined && stamps.get(file) !== stamp) {
      changes.set(file, stamp)
    }
  }
  // Recheck before notifying. A junction or a file link can replace the original path mid-scan.
  if (!changes.size || signal.aborted || (await localDocumentDirectory(dir)) !== root) {
    return []
  }
  const accepted: string[] = []
  for (const [file, stamp] of changes) {
    if (signal.aborted) {
      return []
    }
    if ((await documentStamp(file).catch(() => undefined)) === stamp) {
      accepted.push(file)
      stamps.set(file, stamp)
    }
  }
  return accepted
}

export const subscribeLocalDirectory: typeof subscribeViaWatcherProcess = async (
  dir,
  callback,
  opts,
  hooks
) => {
  const { subscribeViaWatcherProcess } = await import('../watcher-process/parcel-watcher-process')
  return subscribeViaWatcherProcess(dir, callback, { ...opts, localDocuments: true }, hooks)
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
