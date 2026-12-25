/** Local projects that need the `\\wsl.localhost` bridge and that no move to a WSL host takes. */
import { wslUncPathSubject } from '../../shared/file-access/wsl-paths'
import { splitWorktreeId } from '../../shared/worktree/id'
import { unmovedLocalRows, type WslUsageStore } from './wsl-usage-projects'
import { asSharePath } from './wsl-usage-snapshot'

export type WslUnmovableBridgeProjects = {
  /** On a Windows drive, but opened through a distro (`\\wsl.localhost\<d>\mnt\c`). */
  windowsDrive: number
  /** Outside every distro, with worktrees, or the place for new ones, reached through one. */
  distroWorktrees: number
}

const isThroughDistro = (path: string | undefined): boolean =>
  path !== undefined && wslUncPathSubject(asSharePath(path)) !== null

/** From saved rows alone: a worktree deleted outside Orca counts until its row goes. */
export function countUnmovableBridgeProjects(store: WslUsageStore): WslUnmovableBridgeProjects {
  const reposWithWorktreeThroughDistro = new Set(
    Object.keys(store.getAllWorktreeMeta()).flatMap((id) => {
      const worktree = splitWorktreeId(id)
      return worktree && isThroughDistro(worktree.worktreePath) ? [worktree.repoId] : []
    })
  )
  const counts = { windowsDrive: 0, distroWorktrees: 0 }
  for (const { path, repo } of unmovedLocalRows(store)) {
    const share = wslUncPathSubject(asSharePath(path))
    if (share?.drive) {
      counts.windowsDrive += 1
    } else if (
      !share &&
      repo &&
      (isThroughDistro(repo.worktreeBasePath?.trim()) ||
        reposWithWorktreeThroughDistro.has(repo.id))
    ) {
      counts.distroWorktrees += 1
    }
  }
  return counts
}
