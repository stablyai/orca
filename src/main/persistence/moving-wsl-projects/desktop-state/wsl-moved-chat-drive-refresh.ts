import { toWslDistroUncPath } from '../../../../shared/wsl-move/wsl-mapped-drive-paths'
import { splitWorktreeIdForFilesystem } from '../../../../shared/worktree/id'
import { readWslMappedDriveShareNow } from '../../../wsl/filesystem/wsl-mapped-drive-share'
import { readableWslMoveFence } from '../quiescence/wsl-move-scope-guard'

// A drive in a stopped distro answers only once it boots.
const DRIVE_ANSWER_TIMEOUT_MS = 10_000

/** Before a moved chat resumes: re-reads where its drive letter leads, so a reused letter isn't. */
export async function refreshWslMovedChatDrive(workspaceId: string): Promise<void> {
  const worktree = splitWorktreeIdForFilesystem(workspaceId)
  const drives = worktree && readableWslMoveFence()?.hostMappedDrives.get(worktree.repoId)
  if (drives && toWslDistroUncPath(worktree.worktreePath, drives) !== worktree.worktreePath) {
    await readWslMappedDriveShareNow(worktree.worktreePath[0], undefined, DRIVE_ANSWER_TIMEOUT_MS)
  }
}
