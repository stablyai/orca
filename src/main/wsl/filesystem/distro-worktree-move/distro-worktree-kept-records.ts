/** The old folders of finished moves: still recorded in their repos, no longer the project's. */
import { join, win32 } from 'node:path'
import { errorMessage } from '../../../../shared/errors/error-message'
import { readWorktreeLinks } from '../../../git/worktrees/removal/worktree-prune-guard'
import { isKeptOldRecord } from './distro-worktree-move-git'
import {
  isDistroWorktreeMoveSettled,
  listDistroWorktreeMoves
} from './distro-worktree-move-journal'

const sameFolder = (a: string, b: string): boolean =>
  win32.resolve(a).toLowerCase() === win32.resolve(b).toLowerCase()

/** A repo's worktree records, without those Orca's own journal says moved out. */
export async function readWorktreeRecordsInUse(
  userDataPath: string,
  commonDir: string
): Promise<{ entry: string; link: string }[]> {
  const records = await readWorktreeLinks(join(commonDir, 'worktrees'))
  const moved = settledWorktrees(userDataPath)
  const kept = await Promise.all(
    records.map(
      async ({ entry, link }) =>
        moved.some(
          (worktree) =>
            sameFolder(worktree.entry, entry) && link.replace(/\/\.git$/, '') === worktree.oldPath
          // Gone once someone made another worktree under the same name.
        ) && (await isKeptOldRecord(entry))
    )
  )
  return records.filter((_record, index) => !kept[index])
}

/** None while the journal can't be read: an old folder then counts rather than a live one not. */
function settledWorktrees(userDataPath: string) {
  try {
    return listDistroWorktreeMoves(userDataPath)
      .filter(isDistroWorktreeMoveSettled)
      .flatMap(({ worktrees }) => worktrees)
  } catch (error) {
    console.warn('[distro-worktree-move] Could not read the moves:', errorMessage(error))
    return []
  }
}
