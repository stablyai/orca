/** One look at whether Git for Windows can take a C:\ project over, with its worktrees in the distro. */
import type { DistroWorktreeMovePlan } from '#shared/wsl-move/distro-worktree-move-types'
import type {
  WslDriveProjectBlocker,
  WslDriveProjectPreview,
  WslDriveProjectTarget
} from '#shared/wsl-move/wsl-drive-project-types'
import { looksInDistro, withoutRepair, withoutWorktrees } from './wsl-worktrees-in-distro'

export type WslDriveProjectCheck = {
  preview: WslDriveProjectPreview
  /** Blockers besides the workspaces `worktreeMoves` speaks for. */
  otherBlockers: WslDriveProjectBlocker[]
  worktreeMoves: DistroWorktreeMovePlan | null
}

/** `startDistro`: the user asked for it; the look itself never starts one. */
export async function checkWslDriveProject(
  projectId: string,
  startDistro: boolean,
  { target, runsWindowsGit }: { target: WslDriveProjectTarget; runsWindowsGit: boolean }
): Promise<WslDriveProjectCheck> {
  const preview = await window.api.wslDriveProject.preview(projectId, target)
  const isAsked = preview.blockers.some(
    (blocker) =>
      blocker.kind === 'wsl-authored-worktrees' && blocker.paths.some(looksInDistro(projectId))
  )
  const plan = isAsked
    ? await window.api.wslDriveProject.checkWorktreeMoves({ projectId, startDistro })
    : null
  const isShown =
    plan !== null &&
    plan.outcome !== 'not-applicable' &&
    (plan.outcome !== 'checked' || plan.worktrees.length > 0)
  if (!isShown) {
    return { preview, otherBlockers: preview.blockers, worktreeMoves: null }
  }
  const inDistro =
    plan.outcome === 'checked'
      ? (path: string) => plan.worktrees.some((worktree) => worktree.path === path)
      : looksInDistro(projectId)
  return {
    preview,
    // The card says its own outcome. On WSL Git, the move also takes those on a drive.
    otherBlockers: (runsWindowsGit
      ? withoutWorktrees(preview.blockers, inDistro)
      : withoutRepair(preview.blockers)
    ).filter((blocker) => blocker.kind !== plan.outcome),
    worktreeMoves: plan
  }
}
