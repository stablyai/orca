import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { mayHaveDistroWorktreeMoves } from '../../wsl/filesystem/distro-worktree-move/distro-worktree-move-journal'
import { mayHaveWslDriveUncConversions } from '../../wsl/filesystem/wsl-drive-unc-conversion-journal'
import { wslHostsGateOpen } from '../../wsl/host-lifecycle/wsl-host-gate'

/** Finishes journaled conversions and worktree moves before the profile opens, on every platform. */
export async function finishJournaledProjectMoves(
  userDataPath: string,
  profileId: string,
  onProgress?: (stage: string) => void
): Promise<void> {
  const paths = { userDataPath, profileUserDataPath: getProfileUserDataPath(), profileId }
  const progressOf = (stage: string) => {
    onProgress?.(stage)
    return { ...paths, onProgress: () => onProgress?.(stage) }
  }
  if (wslHostsGateOpen() && mayHaveWslDriveUncConversions(userDataPath, profileId)) {
    const options = progressOf('wsl-drive-unc-conversion')
    const { runPendingWslDriveUncConversions } =
      await import('../../wsl/filesystem/wsl-drive-unc-conversion-startup')
    await runPendingWslDriveUncConversions(options)
  }
  // Whatever the gate says now: a branch may be between two folders.
  if (mayHaveDistroWorktreeMoves(userDataPath, profileId)) {
    const options = progressOf('distro-worktree-move')
    const { runPendingDistroWorktreeMoves } =
      await import('../../wsl/filesystem/distro-worktree-move/distro-worktree-move-startup')
    await runPendingDistroWorktreeMoves(options)
  }
}
