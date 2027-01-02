import {
  getRepoExecutionHostId,
  getRepoRoutingConnectionId
} from '#shared/execution-host/execution-host'
import { isFolderRepo } from '#shared/repository/repo-kind'
import type { HostWorktreeTarget } from '#shared/worktree/host-qualified-identity'
import { splitWorktreeIdForFilesystem } from '#shared/worktree/id'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import type { Store } from '../../../persistence/loading-store/store'
import type { ProjectRuntimeResolutionStore } from '../../../workspaces/execution-host/local-project-runtime-resolution'
import { getLocalProjectWorktreeGitOptions } from '../../../workspaces/execution-host/project-runtime-git-options'
import { blockedWslDistroForPath } from '../../../wsl/filesystem/wsl-unc-access-gate'

type PushRouteStore = ProjectRuntimeResolutionStore &
  Pick<Store, 'getRepos' | 'peekWorktreeMetaForHost'>

/** Call before saving metadata, then with what was saved: a changed review or fork changes where pushes go. */
export function trackWorktreePushRoute(
  store: PushRouteStore,
  target: HostWorktreeTarget
): (saved: WorktreeMeta) => Promise<void> {
  const { linkedPR, linkedGitLabMR, pushTarget } =
    store.peekWorktreeMetaForHost(target.id, target.hostId) ?? {}
  return async (saved) => {
    if (
      linkedPR === saved.linkedPR &&
      linkedGitLabMR === saved.linkedGitLabMR &&
      pushTarget === saved.pushTarget
    ) {
      return
    }
    const parsed = splitWorktreeIdForFilesystem(target.id)
    const repo = store
      .getRepos()
      .find(
        (entry) => entry.id === parsed?.repoId && getRepoExecutionHostId(entry) === target.hostId
      )
    if (!parsed || !repo || isFolderRepo(repo) || getRepoRoutingConnectionId(repo)) {
      return
    }
    try {
      const gitOptions = getLocalProjectWorktreeGitOptions(store, repo)
      if (await blockedWslDistroForPath(parsed.worktreePath, gitOptions.wslDistro)) {
        return
      }
      const [{ updateWorktreePushRoute }, { resolveRuntimeGitLabIssueSourceRemote }] =
        await Promise.all([
          import('../../../git/remotes/worktree-fork-push-route'),
          import('../../integrations/gitlab/runtime-gitlab-issue-source-remote')
        ])
      const before = { linkedPR, linkedGitLabMR, pushTarget }
      await updateWorktreePushRoute(parsed.worktreePath, before, saved, {
        repo,
        gitOptions,
        findMergeRequestRemote: resolveRuntimeGitLabIssueSourceRemote
      })
    } catch (error) {
      console.warn(`[git] failed to update where ${parsed.worktreePath} pushes:`, error)
    }
  }
}
