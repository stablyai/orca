/**
 * Partition folders whose session this run loaded. Windows keeps a loaded session's files open, so
 * deleting the folder then fails half-way (EBUSY); it is deleted on the next start instead, before
 * any route session loads. The session's data is already cleared through Chromium when it is queued.
 */
import { readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { runKeyedSerializedOperation } from '../../../../shared/concurrency/keyed-serialized-operations'
import { durableWriteTempPath, writeFileDurable } from '../../../filesystem/durable-file-write'
import {
  normalizeRuntimePathForComparison,
  relativePathInsideRoot
} from '../../../../shared/file-access/cross-platform-path'
import { PENDING_DELETES_FILE_NAME } from './browser-route-partition-files'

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

const pendingWrites = new Map<string, Promise<void>>()

async function readPending(filePath: string): Promise<string[]> {
  try {
    const parsed: unknown = JSON.parse(await readFile(filePath, 'utf8'))
    return Array.isArray(parsed) ? parsed.filter((entry) => typeof entry === 'string') : []
  } catch (error) {
    if (
      error instanceof SyntaxError ||
      (error instanceof Error && 'code' in error && error.code === 'ENOENT')
    ) {
      return []
    }
    throw error
  }
}

function updatePending(filePath: string, update: (current: string[]) => string[]): Promise<void> {
  return runKeyedSerializedOperation(pendingWrites, filePath, async () => {
    const directories = [...new Set(update(await readPending(filePath)))]
    await writeFileDurable(
      durableWriteTempPath(filePath),
      filePath,
      `${JSON.stringify(directories)}\n`
    )
  })
}

export function queueBrowserRoutePartitionDirectoryDelete(
  filePath: string,
  directory: string
): Promise<void> {
  return updatePending(filePath, (current) => [...current, directory])
}

/** Startup, before route sessions load. A folder bound again since it was queued is kept: it is in use. */
export async function deletePendingBrowserRoutePartitionDirectories(input: {
  filePath: string
  partitionDataRoot: string
  isBound: (directory: string) => boolean
  removeDirectory: (directory: string) => Promise<void>
  resolvePath?: (path: string) => string
}): Promise<unknown[]> {
  const pending = await runKeyedSerializedOperation(pendingWrites, input.filePath, () =>
    readPending(input.filePath)
  )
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
  await updatePending(input.filePath, (current) => [
    ...kept,
    ...current.filter((directory) => !processed.has(directory))
  ])
  return failures
}
