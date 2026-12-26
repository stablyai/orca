import { cpSync, existsSync, rmSync } from 'node:fs'
import { dirname } from 'node:path'
import { errorMessage } from '#shared/errors/error-message'
import { renameFileWithWindowsRetry } from '#shared/file-write/windows-retry-file-operations'
import { syncDirectoryDurablySync } from '../../filesystem/durable-file-write'

export type HistoryFolderMove = {
  from: string
  /** The same as `from` when the folder keeps its name. */
  to: string
  /** What changes inside, before the folder gets its new name: it isn't looked at again there. */
  edit: (folder: string) => void
}

// Each blocks startup for a second or two, and a startup without progress for 30 s is ended.
const MAX_FULL_RETRIES = 5

/** One folder that can't move holds up no other; the first failure is thrown at the end. */
export function moveHistoryFolders(moves: readonly HistoryFolderMove[]): void {
  const failures: unknown[] = []
  const changedRoots = new Set<string>()
  let blocked = 0
  for (const { from, to, edit } of moves.filter((move) => existsSync(move.from))) {
    const attempts = blocked < MAX_FULL_RETRIES ? undefined : 1
    try {
      if (from === to || existsSync(to)) {
        edit(from)
        if (from !== to) {
          // A terminal opened under the new id since: neither text may replace the other.
          console.warn('[wsl-move] Kept older history next to newer:', from)
        }
        continue
      }
      try {
        edit(from)
        renameFileWithWindowsRetry(from, to, undefined, attempts)
      } catch (error) {
        blocked++
        console.warn('[wsl-move] Copying history that can not be renamed:', errorMessage(error))
        copyIntoPlace({ from, to, edit }, attempts)
      }
      changedRoots.add(dirname(to))
    } catch (error) {
      failures.push(error)
    }
  }
  changedRoots.forEach((root) => syncDirectoryDurablySync(root))
  if (failures.length > 0) {
    throw failures[0]
  }
}

/** On Windows an open handle inside blocks the rename but not reading. The old folder stays. */
function copyIntoPlace({ from, to, edit }: HistoryFolderMove, attempts: number | undefined): void {
  const partial = `${to}.partial`
  try {
    rmSync(partial, { recursive: true, force: true })
    cpSync(from, partial, { recursive: true })
    edit(partial)
    renameFileWithWindowsRetry(partial, to, undefined, attempts)
  } catch (error) {
    rmSync(partial, { recursive: true, force: true })
    throw error
  }
}
