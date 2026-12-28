import type { Repo } from '#shared/repository/repo-types'
import { getRepoRoutingConnectionId } from '#shared/execution-host/execution-host'
import { guardWslUncPathAccess } from '../../../wsl/filesystem/wsl-unc-access-gate'
import {
  listGiteaPullRequests,
  type GiteaListPullRequestsArgs
} from '../../../gitea/pull-request-list'
import { getGiteaPullRequestDetails } from '../../../gitea/pull-request-details'
import { getGiteaPullRequestChecks } from '../../../gitea/pull-request-checks'
import { getGiteaPullRequestFiles } from '../../../gitea/pull-request-files'
import {
  getGiteaPullRequestDiff,
  type GiteaPullRequestDiffArgs
} from '../../../gitea/pull-request-diff'
import { mergeGiteaPullRequest } from '../../../gitea/pull-request-merge'
import type { GiteaMergeMethod } from '#shared/source-control/gitea/gitea-pr-types'

type LocalGitArgs = [] | [{ wslDistro?: string }]

export type RuntimeGiteaCommandsDeps = {
  resolveRepo: (selector: string) => Promise<Repo>
  getLocalGitArgs: (repo: Repo) => LocalGitArgs
}

/**
 * The Gitea commands this host serves for phones. The token stays here: the phone asks for a read by repo selector
 * and receives only the mapped answer, never credentials or the server URL.
 */
export class RuntimeGiteaCommands {
  constructor(private readonly deps: RuntimeGiteaCommandsDeps) {}

  // Phones reload lists on their own; a stopped WSL distro would be booted to read the remote, so only an explicit wake may.
  private async read<T>(
    repoSelector: string,
    wakeWslDistro: boolean,
    read: (args: {
      repoPath: string
      connectionId: string | null
      localGitOptions: { wslDistro?: string }
    }) => Promise<T>
  ): Promise<T> {
    const repo = await this.deps.resolveRepo(repoSelector)
    const localGitOptions = this.deps.getLocalGitArgs(repo)[0] ?? {}
    return guardWslUncPathAccess(
      repo.path,
      () =>
        read({
          repoPath: repo.path,
          connectionId: getRepoRoutingConnectionId(repo),
          localGitOptions
        }),
      { wake: wakeWslDistro, wslDistro: localGitOptions.wslDistro }
    )
  }

  listGiteaRepoPRs(
    repoSelector: string,
    state?: GiteaListPullRequestsArgs['state'],
    page?: number,
    perPage?: number,
    query?: string | null,
    wakeWslDistro = false
  ) {
    return this.read(repoSelector, wakeWslDistro, (args) =>
      listGiteaPullRequests({ ...args, state, page, perPage, query })
    )
  }

  getGiteaRepoPRDetails(repoSelector: string, number: number, wakeWslDistro = false) {
    return this.read(repoSelector, wakeWslDistro, (args) =>
      getGiteaPullRequestDetails({ ...args, number })
    )
  }

  getGiteaRepoPRChecks(
    repoSelector: string,
    number: number,
    headSha?: string | null,
    wakeWslDistro = false
  ) {
    return this.read(repoSelector, wakeWslDistro, (args) =>
      getGiteaPullRequestChecks({ ...args, number, headSha })
    )
  }

  getGiteaRepoPRFiles(
    repoSelector: string,
    number: number,
    headSha?: string | null,
    wakeWslDistro = false
  ) {
    return this.read(repoSelector, wakeWslDistro, (args) =>
      getGiteaPullRequestFiles({ ...args, number, headSha })
    )
  }

  getGiteaRepoPRDiff(
    repoSelector: string,
    args: Pick<GiteaPullRequestDiffArgs, 'number' | 'filePath' | 'expand' | 'headSha'>,
    wakeWslDistro = false
  ) {
    return this.read(repoSelector, wakeWslDistro, (repoArgs) =>
      getGiteaPullRequestDiff({ ...repoArgs, ...args })
    )
  }

  // A write is always the user's own act, so it may wake the distro the remote lives behind.
  mergeGiteaRepoPR(
    repoSelector: string,
    number: number,
    method?: GiteaMergeMethod | null,
    expectedHeadSha?: string | null,
    title?: string | null,
    message?: string | null
  ) {
    return this.read(repoSelector, true, (args) =>
      mergeGiteaPullRequest({ ...args, number, method, expectedHeadSha, title, message })
    )
  }
}
