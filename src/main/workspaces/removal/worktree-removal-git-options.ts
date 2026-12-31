import type { Repo } from '#shared/repository/repo-types'
import { wslDistroForPath } from '../../wsl/filesystem/wsl-unc-access-gate'
import {
  getLocalProjectWorktreeGitOptions,
  type LocalProjectWorktreeGitOptions
} from '../execution-host/project-runtime-git-options'
import type { ProjectRuntimeResolutionStore } from '../execution-host/local-project-runtime-resolution'

/** Deleting a worktree outside WSL must not start a distro that holds another one. */
export function getWorktreeRemovalGitOptions(
  store: ProjectRuntimeResolutionStore,
  repo: Repo,
  worktreePath: string
): LocalProjectWorktreeGitOptions {
  const options = getLocalProjectWorktreeGitOptions(store, repo)
  return process.platform !== 'win32' || options.wslDistro || wslDistroForPath(worktreePath)
    ? options
    : { ...options, keepDistrosStopped: true }
}
