/** One look at whether Git for Windows can take a C:\ project over, with its worktrees in the distro. */
import type { DistroWorktreeMovePlan } from '../../../../shared/wsl-move/distro-worktree-move-types'
import type {
  WslDriveProjectBlocker,
  WslDriveProjectPreview
} from '../../../../shared/wsl-move/wsl-drive-project-types'

export type WslDriveProjectCheck = {
  preview: WslDriveProjectPreview
  /** Blockers besides the workspaces in the distro, which `worktreeMoves` speaks for. */
  otherBlockers: WslDriveProjectBlocker[]
  worktreeMoves: DistroWorktreeMovePlan | null
}

// Only a guess where the distro mounts drives; a running distro gives the real answer.
const looksInDistro = (path: string): boolean => !/^\/mnt\/[a-z](\/|$)/i.test(path)

/** `startDistro`: the user asked for it; the look itself never starts one. */
export async function checkWslDriveProject(
  projectId: string,
  startDistro: boolean
): Promise<WslDriveProjectCheck> {
  const preview = await window.api.wslDriveProject.preview(projectId)
  const isAsked = preview.blockers.some(
    (blocker) => blocker.kind === 'wsl-authored-worktrees' && blocker.paths.some(looksInDistro)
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
      : looksInDistro
  return {
    preview,
    otherBlockers: preview.blockers.flatMap((blocker): WslDriveProjectBlocker[] => {
      if (blocker.kind !== 'wsl-authored-worktrees') {
        // The card says it itself.
        return plan.outcome === blocker.kind ? [] : [blocker]
      }
      const paths = blocker.paths.filter((path) => !inDistro(path))
      return paths.length > 0 ? [{ ...blocker, paths }] : []
    }),
    worktreeMoves: plan
  }
}
