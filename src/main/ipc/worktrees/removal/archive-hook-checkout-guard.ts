import { nativeWindowsMarkerMissing } from '../../../git/worktrees/removal/windows-worktree-removal'
import type { LocalProjectWorktreeGitOptions } from '../../../workspaces/execution-host/project-runtime-git-options'
import {
  captureAcceptedCheckoutGuard,
  type AcceptedCheckoutGuard
} from '../../../workspaces/removal/worktree-removal-gitdir-identity'

/** The checkout an archive hook must keep matching, or null when its `.git` marker is gone. */
export async function captureArchiveHookCheckoutGuard(
  path: string,
  options: LocalProjectWorktreeGitOptions
): Promise<AcceptedCheckoutGuard | null> {
  if (await nativeWindowsMarkerMissing(path, options)) {
    return null
  }
  const guard = await captureAcceptedCheckoutGuard(path, { ...options, recognizeAnnexLink: true })
  const isGitDirPath = path.split(/[\\/]/).at(-1) === '.git'
  return guard.markerOptions.forbidAnyMarker && !isGitDirPath ? null : guard
}
