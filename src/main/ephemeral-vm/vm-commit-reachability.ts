import { isRepoOnCatalogHost } from '#shared/execution-host/execution-host'
import { isWslUncPath } from '#shared/file-access/wsl-paths'
import { pickPreferredGitRemote } from '#shared/git/remotes/preferred-git-remote'
import { isFolderRepo } from '#shared/repository/repo-kind'
import type { Repo } from '#shared/repository/repo-types'
import { offlineGitEnv } from '../git/command-runner/git-environment/git-process-env'
import { gitExecFileAsync } from '../git/command-runner/git-exec-file'
import { isFullGitObjectId } from '../git/refs/resolution/commit-object-ref'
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
    const published = await allCommitsPublished(repo.path)
    assertNoProjectWorktreeCreate(repo)
    return published
  } catch {
    return false
  }
}

async function allCommitsPublished(cwd: string): Promise<boolean> {
  const signal = AbortSignal.timeout(5_000)
  // Pin the Git directory so a missing clone can't fall through to an enclosing repository.
  const read = async (args: string[], stdin?: string) => {
    const { stdout, stderr } = await gitExecFileAsync(['--git-dir=.git', ...args], {
      cwd,
      admissionTier: 'background',
      signal,
      maxBuffer: 2 * 1024 * 1024,
      env: args[0] === 'ls-remote' ? undefined : offlineGitEnv(),
      stdin
    })
    if (stderr) {
      throw new Error('Git could not confirm VM commit coverage.')
    }
    return stdout
  }
  const walk = [
    'rev-list',
    '--max-count=1',
    'HEAD',
    `--exclude=${CHECKPOINT_REFS_PREFIX}/*`,
    '--exclude=refs/orca/pull/*',
    '--exclude=refs/orca/merge-requests/*',
    '--all',
    '--not',
    '--remotes'
  ]
  if (!(await read([...walk, '--']))) {
    return true
  }
  // Skip the network if even counting every tag as published would leave a local commit.
  if (await read([...walk, '--tags', '--'])) {
    return false
  }

  const remote = pickPreferredGitRemote((await read(['remote'])).split(/\r?\n/))
  const tags = await read(['for-each-ref', '--format=%(objectname)%09%(refname)', 'refs/tags/'])
  const advertised = await read(['ls-remote', '--tags', '--refs', '--end-of-options', remote])
  const published = new Set(advertised.split(/\r?\n/))
  // Match both name and tag object. Pass the verified IDs via stdin so moving a tag can't bless new work.
  const exclude = tags
    .split(/\r?\n/)
    .filter((tag) => published.has(tag))
    .map((tag) => tag.split('\t')[0])
    .filter(isFullGitObjectId)
    .map((id) => `^${id}\n`)
    .join('')
  return Boolean(exclude) && !(await read([...walk, '--stdin', '--'], exclude))
}
