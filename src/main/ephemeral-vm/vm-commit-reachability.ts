import { isRepoOnCatalogHost } from '#shared/execution-host/execution-host'
import { isWslUncPath } from '#shared/file-access/wsl-paths'
import { isFolderRepo } from '#shared/repository/repo-kind'
import type { Repo } from '#shared/repository/repo-types'
import { offlineGitEnv } from '../git/command-runner/git-environment/git-process-env'
import { gitExecFileAsync } from '../git/command-runner/git-exec-file'
import { CHECKPOINT_REFS_PREFIX } from '../native-chat/checkpoints/git/git-checkpoint-env'
import { assertNoProjectWorktreeCreate } from '../workspaces/creation/worktree-create-in-flight'

/** Earlier removals can leave local commits on any durable ref, even if the last one didn't. */
export async function vmCommitsOnRemotes(repos: readonly Repo[], repoId: string): Promise<boolean> {
  const [repo] = repos
  if (
    repos.length !== 1 ||
    !repo ||
    repo.id !== repoId ||
    !isRepoOnCatalogHost(repo) ||
    isFolderRepo(repo) ||
    isWslUncPath(repo.path)
  ) {
    return false
  }
  try {
    assertNoProjectWorktreeCreate(repo)
    // Pin the Git directory so a missing clone can't fall through to an enclosing repository.
    const { stdout, stderr } = await gitExecFileAsync(
      [
        '--git-dir=.git',
        'rev-list',
        '--max-count=1',
        'HEAD',
        `--exclude=${CHECKPOINT_REFS_PREFIX}/*`,
        '--all',
        '--not',
        '--remotes',
        '--'
      ],
      {
        cwd: repo.path,
        env: offlineGitEnv(),
        admissionTier: 'background',
        signal: AbortSignal.timeout(5_000),
        maxBuffer: 4096
      }
    )
    assertNoProjectWorktreeCreate(repo)
    return !stdout && !stderr
  } catch {
    return false
  }
}
