import { getRepoDialableSshTargetId } from '../../../shared/execution-host/execution-host'
import type { GitRuntimeOptions } from '../../git/command-runner/git-runtime-options'
import type { Repo } from '../../../shared/repository/repo-types'
import type { RepoCommandKind } from '#shared/workspace-setup/repo-command-kind'
import {
  getRepoCommandRelativePath,
  readIssueCommandUnlessWslStopped,
  writeIssueCommandUnlessWslStopped
} from '../../workspace-hooks/issue-command-file'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import { joinWorktreeRelativePath } from '../../filesystem/runtime-relative-paths'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import { assertWslMoveRepoWritable } from '../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'

type RuntimeRepositoryIssueCommandDeps = {
  resolveRepo: (selector: string) => Promise<Repo>
  getLocalGitArgs: (repo: Repo) => [] | [GitRuntimeOptions]
  getStore?: () => RuntimeStore | null
}

export class RuntimeRepositoryIssueCommand {
  constructor(private readonly deps: RuntimeRepositoryIssueCommandDeps) {}

  async read(
    repoSelector: string,
    options: { wakeWslDistro?: boolean } = {},
    kind: RepoCommandKind = 'issue'
  ) {
    const repo = await this.deps.resolveRepo(repoSelector)
    if (isFolderRepo(repo)) {
      return {
        localContent: null,
        sharedContent: null,
        effectiveContent: null,
        localFilePath: '',
        source: 'none' as const
      }
    }
    const connectionId = getRepoDialableSshTargetId(repo)
    if (!connectionId) {
      // A paired client's Settings render must not start this host's stopped distro.
      return readIssueCommandUnlessWslStopped(
        repo.path,
        { ...options, gitOptions: () => this.deps.getLocalGitArgs(repo)[0] ?? {} },
        kind
      )
    }
    // Why: an `ssh:` repo is not served here; an issue command reads as absent, a review one as unavailable.
    return {
      ...(kind === 'review' ? { status: 'error' as const } : {}),
      localContent: null,
      sharedContent: null,
      effectiveContent: null,
      localFilePath: joinWorktreeRelativePath(repo.path, getRepoCommandRelativePath(kind)),
      source: 'none' as const
    }
  }

  /** Save a private override on its execution host; blank content restores the shared command. */
  async write(
    repoSelector: string,
    content: string,
    options: { wakeWslDistro?: boolean } = {},
    kind: RepoCommandKind = 'issue'
  ): Promise<{ ok: true }> {
    const repo = await this.deps.resolveRepo(repoSelector)
    assertWslMoveRepoWritable(this.deps.getStore?.() ?? undefined, repo)
    if (isFolderRepo(repo)) {
      return { ok: true }
    }
    // Why: an `ssh:` repo is not served here; an issue command is dropped, as when it was unreachable.
    if (!getRepoDialableSshTargetId(repo)) {
      await writeIssueCommandUnlessWslStopped(
        repo.path,
        content,
        () => this.deps.getLocalGitArgs(repo)[0] ?? {},
        options,
        kind
      )
    } else if (kind === 'review') {
      throw new Error("Orca can't save a review command for a project this server opens over SSH.")
    }
    return { ok: true }
  }
}
