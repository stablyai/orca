/**
 * Partition folders whose session this run loaded. Windows keeps a loaded session's files open, so
 * deleting the folder then fails half-way (EBUSY); it is deleted on the next start instead, before
 * any session loads. The session's data is already cleared through Chromium when it is queued.
 */
import { readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import {
  normalizeRuntimePathForComparison,
  relativePathInsideRoot
} from '../../../../shared/file-access/cross-platform-path'

const PENDING_DELETES_FILE_NAME = 'browser-route-partition-pending-deletes.json'
const writeQueues = new Map<string, Promise<void>>()

function enqueuePendingWrite<T>(filePath: string, task: () => Promise<T>): Promise<T> {
  const previous = writeQueues.get(filePath) ?? Promise.resolve()
  const run = previous.catch(() => {}).then(task)
  const tracked = run.then(
    () => {},
    () => {}
  )
  writeQueues.set(filePath, tracked)
  void tracked.finally(() => {
    if (writeQueues.get(filePath) === tracked) {
      writeQueues.delete(filePath)
    }
  })
  return run
}

// Why per profile: Partitions is shared across Orca profiles but bindings are not, so only the
// profile that queued a folder can tell whether it was bound again.
export function browserRoutePartitionPendingDeletesPath(bindingFilePath: string): string {
  return join(dirname(bindingFilePath), PENDING_DELETES_FILE_NAME)
}

/** Comparison key for a partition folder: resolved, and case-folded for Windows paths. */
export function browserRoutePartitionDirectoryKey(
  directory: string,
  resolvePath: (path: string) => string = resolve
): string {
  return normalizeRuntimePathForComparison(resolvePath(directory))
}

function isStrictlyInside(
  partitionDataRoot: string,
  directory: string,
  resolvePath: (path: string) => string
): boolean {
  const relative = relativePathInsideRoot(resolvePath(partitionDataRoot), resolvePath(directory))
  return relative !== null && relative !== ''
}

async function readPending(filePath: string): Promise<string[]> {
  try {
    const parsed: unknown = JSON.parse(await readFile(filePath, 'utf8'))
    return Array.isArray(parsed) ? parsed.filter((entry) => typeof entry === 'string') : []
  } catch {
    // Missing or corrupt list only costs a folder that stays until a later removal queues it again.
    return []
  }
}

async function writePending(filePath: string, directories: readonly string[]): Promise<void> {
  const temp = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`
  await writeFile(temp, `${JSON.stringify([...new Set(directories)])}\n`)
  await rename(temp, filePath)
}

export function queueBrowserRoutePartitionDirectoryDelete(
  filePath: string,
  directory: string
): Promise<void> {
  return enqueuePendingWrite(filePath, async () => {
    const current = await readPending(filePath)
    await writePending(filePath, [...current, directory])
  })
}

/** Startup, before sessions load. A folder bound again since it was queued is kept: it is in use. */
export async function deletePendingBrowserRoutePartitionDirectories(input: {
  filePath: string
  partitionDataRoot: string
  isBound: (directory: string) => boolean
  removeDirectory: (directory: string) => Promise<void>
  resolvePath?: (path: string) => string
}): Promise<unknown[]> {
  const pending = await enqueuePendingWrite(input.filePath, () => readPending(input.filePath))
  if (pending.length === 0) {
    return []
  }
  const resolvePath = input.resolvePath ?? resolve
  const failures: unknown[] = []
  const kept: string[] = []
  for (const directory of pending) {
    // Why: the list is a file on disk; a recursive delete must never reach outside Partitions.
    if (!isStrictlyInside(input.partitionDataRoot, directory, resolvePath)) {
      continue
    }
    if (input.isBound(directory)) {
      continue
    }
    try {
      await input.removeDirectory(directory)
    } catch (error) {
      failures.push(error)
      kept.push(directory)
    }
  }
  // Keep folders queued while a delete above was awaiting.
  const processed = new Set(pending)
  await enqueuePendingWrite(input.filePath, async () => {
    const latest = await readPending(input.filePath)
    await writePending(input.filePath, [
      ...kept,
      ...latest.filter((directory) => !processed.has(directory))
    ])
  })
  return failures
}
