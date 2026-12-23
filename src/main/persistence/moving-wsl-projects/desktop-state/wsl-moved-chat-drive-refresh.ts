import { toWslDistroUncPath } from '../../../../shared/wsl-move/wsl-mapped-drive-paths'
import { splitWorktreeIdForFilesystem } from '../../../../shared/worktree/id'
import { classifyDriveLetters } from '../../../wsl/filesystem/drive-letter-kinds'
import { confirmWslMappedDriveLetterFromGate } from '../../../wsl/filesystem/wsl-mapped-drive-gate-checks'
import { readableWslMoveFence } from '../quiescence/wsl-move-scope-guard'

// One resume asks more than once.
const ANSWER_MAX_AGE_MS = 10_000

/**
 * Before a moved chat resumes: asks Windows where its drive letter leads now. Never opens the
 * drive, which could boot whichever distro it leads to.
 */
export async function refreshWslMovedChatDrive(workspaceId: string): Promise<void> {
  const worktree = splitWorktreeIdForFilesystem(workspaceId)
  const drives = worktree && readableWslMoveFence()?.hostMappedDrives.get(worktree.repoId)
  if (drives && toWslDistroUncPath(worktree.worktreePath, drives) !== worktree.worktreePath) {
    await classifyDriveLetters([worktree.worktreePath[0]], undefined, ANSWER_MAX_AGE_MS)
    // When that run failed, the registry still names a persistent mapping.
    await confirmWslMappedDriveLetterFromGate(worktree.worktreePath)
  }
}
