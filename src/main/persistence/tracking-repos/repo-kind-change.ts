import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import type { Project, ProjectHostSetup } from '../../../shared/project/project-types'
import type { Repo } from '../../../shared/repository/repo-types'
import { getRepoExecutionHostId } from '../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import { findExtraFolderWorkspaceIds } from '../../workspaces/catalog/folder-workspace-meta-presence'

/** Switching to git-only listing must not hide folder workspaces and trigger saved-tab purging. */
export function assertKindChangeKeepsFolderWorkspaces(
  repo: Repo,
  nextKind: Repo['kind'] | undefined,
  worktreeMeta: PersistedState['worktreeMeta']
): void {
  if (nextKind !== 'git' || !isFolderRepo(repo)) {
    return
  }
  const count = findExtraFolderWorkspaceIds(repo, worktreeMeta).length
  if (count > 0) {
    throw new Error(
      `This folder project has ${count} other workspace${count === 1 ? '' : 's'} that a Git project can't show, so its type was not changed. Delete ${count === 1 ? 'that workspace' : 'those workspaces'} first, or keep it as a folder project.`
    )
  }
}

/** A Folder repo that became Git must not stay listed as a folder member of its projects. */
export function markRepoProjectMembersAsGit(
  projects: readonly Project[] | undefined,
  setups: readonly ProjectHostSetup[] | undefined,
  repo: Repo
): void {
  const hostId = getRepoExecutionHostId(repo)
  const now = Date.now()
  for (const project of projects ?? []) {
    const projectSetups = (setups ?? []).filter((setup) => setup.projectId === project.id)
    // A member without a host means the repo on the project's own host; another host can reuse the id.
    const isOnRepoHost =
      projectSetups.length === 0 || projectSetups.some((setup) => setup.hostId === hostId)
    let changed = false
    for (const member of project.members ?? []) {
      if (
        member.repoId === repo.id &&
        member.kind === 'folder' &&
        (member.sourceHostId ? member.sourceHostId === hostId : isOnRepoHost)
      ) {
        member.kind = 'git'
        changed = true
      }
    }
    if (changed) {
      // A member edit, so portable merges must see a newer revision, as project-record-mutations does.
      project.configUpdatedAt = Math.max(now, (project.configUpdatedAt ?? 0) + 1)
      project.updatedAt = now
    }
  }
}
