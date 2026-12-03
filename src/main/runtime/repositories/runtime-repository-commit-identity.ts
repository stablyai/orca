import type { Repo } from '../../../shared/repository/repo-types'
import { GitCommitIdentityError } from '../../../shared/git/identity/git-commit-identity-error'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import { isRepoOnCatalogHost } from '../../../shared/execution-host/execution-host'
import {
  readGitCommitIdentity,
  type RepoCommitIdentity,
  type RepoCommitIdentityValues,
  type SetRepoCommitIdentityResult
} from '../../../shared/git/identity/repo-commit-identity'
import { writeGitCommitIdentity } from '../../git/repositories/git-commit-identity-persistence'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import type { GitRuntimeOptions } from '../../git/command-runner/git-runtime-options'
import { assertWslMoveRepoWritable } from '../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import {
  assertWslUncPathRunning,
  runAsWslUserAct,
  wslDistroForPath
} from '../../wsl/filesystem/wsl-unc-access-gate'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import type { RuntimeRepoSelector } from '../workspaces/catalog/runtime-repo-selector'

type RuntimeRepositoryCommitIdentityDeps = {
  resolveRepo: (selector: RuntimeRepoSelector) => Promise<Repo>
  getLocalGitOptions: (repo: Repo) => GitRuntimeOptions
  getStore: () => RuntimeStore | null
}

export class RuntimeRepositoryCommitIdentity {
  constructor(private readonly deps: RuntimeRepositoryCommitIdentityDeps) {}

  async read(repoSelector: RuntimeRepoSelector): Promise<RepoCommitIdentity> {
    try {
      const repo = await this.resolveGitRepo(repoSelector)
      const gitOptions = this.deps.getLocalGitOptions(repo)
      await assertWslUncPathRunning(repo.path, gitOptions.wslDistro)
      const runGit = (args: string[]) => gitExecFileAsync(args, { cwd: repo.path, ...gitOptions })
      await this.assertRepoRoot(runGit)
      return await readGitCommitIdentity(runGit)
    } catch (error) {
      if (error instanceof GitCommitIdentityError) {
        throw error
      }
      throw new GitCommitIdentityError(
        'git_commit_identity_read_failed',
        'Could not read Git commit identity.',
        { detail: error instanceof Error ? error.message : String(error) }
      )
    }
  }

  async write(
    repoSelector: RuntimeRepoSelector,
    identity: { name: string; email: string } | null,
    expected: RepoCommitIdentityValues
  ): Promise<SetRepoCommitIdentityResult> {
    try {
      const repo = await this.resolveGitRepo(repoSelector)
      assertWslMoveRepoWritable(this.deps.getStore() ?? undefined, repo)
      const gitOptions = this.deps.getLocalGitOptions(repo)
      return await runAsWslUserAct(wslDistroForPath(repo.path, gitOptions.wslDistro), async () => {
        const runGit = (args: string[]) =>
          gitExecFileAsync(args, { cwd: repo.path, ...gitOptions, terminationBarrier: true })
        await this.assertRepoRoot(runGit)
        assertWslMoveRepoWritable(this.deps.getStore() ?? undefined, repo)
        return writeGitCommitIdentity(
          runGit,
          repo.path,
          gitOptions.wslDistro,
          identity,
          () => assertWslMoveRepoWritable(this.deps.getStore() ?? undefined, repo),
          expected
        )
      })
    } catch (error) {
      if (error instanceof GitCommitIdentityError) {
        throw error
      }
      throw new GitCommitIdentityError(
        'git_commit_identity_write_failed',
        'Could not save or confirm Git commit identity.',
        { detail: error instanceof Error ? error.message : String(error) }
      )
    }
  }

  private async resolveGitRepo(selector: RuntimeRepoSelector): Promise<Repo> {
    const repo = await this.deps.resolveRepo(selector)
    if (isFolderRepo(repo)) {
      throw new GitCommitIdentityError(
        'git_commit_identity_folder',
        'Open a Git repository to configure its commit identity.'
      )
    }
    if (!isRepoOnCatalogHost(repo)) {
      throw new GitCommitIdentityError(
        'git_commit_identity_wrong_host',
        'Connect to the Orca server that hosts this repository to configure its Git commit identity.'
      )
    }
    return repo
  }

  private async assertRepoRoot(
    runGit: (args: string[]) => Promise<{ stdout: string }>
  ): Promise<void> {
    const { stdout } = await runGit(['rev-parse', '--show-prefix'])
    if (stdout.replace(/\r?\n$/, '') !== '') {
      throw new GitCommitIdentityError(
        'git_commit_identity_not_root',
        'The project path is no longer the root of a Git repository.'
      )
    }
  }
}
