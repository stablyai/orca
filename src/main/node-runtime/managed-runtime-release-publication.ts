import { stat } from 'node:fs/promises'
import { renameFileWithWindowsRetryAsync } from '../../shared/file-write/windows-retry-file-operations'

// Endpoint security can hold a recently used release for seconds on Windows.
const publishRename = (from: string, to: string, signal?: AbortSignal) =>
  renameFileWithWindowsRetryAsync(from, to, undefined, { attempts: 25, signal })

export async function publishRuntimeRelease(
  release: string,
  folder: string,
  previous: string,
  signal: AbortSignal
): Promise<void> {
  const hasPrevious = await stat(folder).then(
    () => true,
    () => false
  )
  if (!hasPrevious) {
    await publishRename(release, folder, signal)
    return
  }
  await publishRename(folder, previous, signal)
  // Once the old copy moves, finish or restore the swap even if the caller cancels.
  try {
    await publishRename(release, folder)
  } catch (error) {
    await publishRename(previous, folder)
    throw error
  }
}
