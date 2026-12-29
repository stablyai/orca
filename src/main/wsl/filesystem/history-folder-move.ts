import { cp, rm, stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import { errorMessage } from '#shared/errors/error-message'
import { renameFileWithWindowsRetryAsync } from '#shared/file-write/windows-retry-file-operations'
import { syncDirectory } from '../../filesystem/durable-file-write'

export type HistoryFolderMove = {
  from: string
  /** The same as `from` when the folder keeps its name. */
  to: string
  /** What changes inside, before the folder gets its new name: it isn't looked at again there. */
  edit: (folder: string) => void | Promise<void>
}

// Each holds startup up for a second or two, and a startup without progress for 30 s is ended.
const MAX_FULL_RETRIES = 5

/** One folder that can't move holds up no other; the first failure is thrown at the end. */
export async function moveHistoryFolders(moves: readonly HistoryFolderMove[]): Promise<void> {
  const failures: unknown[] = []
  const changedRoots = new Set<string>()
  let blocked = 0
  for (const { from, to, edit } of moves) {
    const retry = blocked < MAX_FULL_RETRIES ? {} : { attempts: 1 }
    try {
      if (!(await isThere(from))) {
        continue
      }
      if (from === to || (await isThere(to))) {
        await edit(from)
        if (from !== to) {
          // A terminal opened under the new id since: neither text may replace the other.
          console.warn('[wsl-move] Kept older history next to newer:', from)
        }
        continue
      }
      try {
        await edit(from)
        await renameFileWithWindowsRetryAsync(from, to, undefined, retry)
        // A copy that an earlier start didn't finish.
        await rm(`${to}.partial`, { recursive: true, force: true }).catch(() => {})
      } catch (error) {
        blocked++
        console.warn('[wsl-move] Copying history that can not be renamed:', errorMessage(error))
        await copyIntoPlace({ from, to, edit }, retry)
      }
      changedRoots.add(dirname(to))
    } catch (error) {
      failures.push(error)
    }
  }
  for (const root of changedRoots) {
    await syncDirectory(root)
  }
  if (failures.length > 0) {
    throw failures[0]
  }
}

/** On Windows an open handle inside blocks the rename but not reading. The old folder stays. */
async function copyIntoPlace(
  { from, to, edit }: HistoryFolderMove,
  retry: { attempts?: number }
): Promise<void> {
  const partial = `${to}.partial`
  try {
    await rm(partial, { recursive: true, force: true })
    await cp(from, partial, { recursive: true })
    await edit(partial)
    await renameFileWithWindowsRetryAsync(partial, to, undefined, retry)
  } catch (error) {
    await rm(partial, { recursive: true, force: true })
    throw error
  }
}

/** A folder that can't be looked at isn't gone: that has to fail. */
async function isThere(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return false
    }
    throw error
  }
}
