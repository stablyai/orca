import { readCachedRemoteVerbose } from '../../../git/remotes/remote-verbose-cache'
import {
  deriveOriginStandInRemoteName,
  isLocalFilesystemRemote,
  normalizeGitRemoteUrl,
  parseGitRemoteVerboseOutput
} from '#shared/git/remotes/git-remote-identity'
import { parseGitRemoteFetchUrls } from '#shared/git/remotes/git-remote-url-index'
import { getPublicForgeProviderForHost } from '#shared/git/remotes/public-forge-host'
import type { GhAccountBinding } from '../../../../shared/github/accounts/account-binding'
import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '../../../../shared/github/repositories/repository-identity'
import type {
  ListWorkItemsBatchResult,
  ListWorkItemsResult
} from '../../../../shared/github/work-items/work-item-types'
import type { IssueSourcePreference, Repo } from '../../../../shared/repository/repo-types'
import type { LocalProjectGhExecOptions } from '../../../workspaces/execution-host/project-runtime-git-options'
import { countWorkItems } from '../../../github/client/list/count-work-items'
import { getWorkItem, getWorkItemByOwnerRepo } from '../../../github/client/fetch/get-work-item'
import { listAssignableUsers, listLabels } from '../../../github/issues/issue-field-options'
import { resolveIssueGitHubApiRepositorySource } from '../../../github/repositories/github-api-repository'
import { listIssues } from '../../../github/issues/issues'
import { listWorkItemQueries, listWorkItems } from '../../../github/client/list/list-work-items'
import type { MainWorkItem } from '../../../github/client/map/work-item-field-coercion'
import {
  listGhAccountBindingInventory,
  validateGhAccountBinding
} from '../../../github/accounts/gh-account-binding-inventory'
import { getRateLimit } from '../../../github/api/rate-limit'
import { resolveGhAccountRequiredHost } from '../../../github/accounts/account-binding-required-host'
import { getWorkItemDetails } from '../../../github/work-items/work-item-details'
import { getRepoRoutingConnectionId } from '../../../../shared/execution-host/execution-host'
import type { RuntimeRepoSelector } from '../../workspaces/catalog/runtime-repo-selector'
import { assertWslUncPathRunning } from '../../../wsl/filesystem/wsl-unc-access-gate'
import { readGitHubRepoPathUnlessWslStopped } from '../../../github/repositories/github-repo-routing'

type LocalGitArgs = [] | [LocalProjectGhExecOptions]

type RuntimeGitHubRepositoryQueryCommandsDeps = {
  resolveRepo: (selector: RuntimeRepoSelector) => Promise<Repo>
  getLocalGitArgs: (repo: Repo) => LocalGitArgs
}

export class RuntimeGitHubRepositoryQueryCommands {
  constructor(private readonly deps: RuntimeGitHubRepositoryQueryCommandsDeps) {}

  async listRepoWorkItems(
    repoSelector: string,
    limit?: number,
    query?: string,
    page?: number,
    noCache?: boolean,
    /** A client's Tasks Refresh, search or single-repo open; anything else is passive. */
    options: { wakeWslDistro?: boolean; skipExhausted?: boolean } = {}
  ): Promise<ListWorkItemsResult<MainWorkItem>> {
    const repo = await this.deps.resolveRepo(repoSelector)
    const localGitArgs = this.deps.getLocalGitArgs(repo)
    return readGitHubRepoPathUnlessWslStopped(
      repo.path,
      localGitArgs[0]?.wslDistro,
      () =>
        listWorkItems({
          repoPath: repo.path,
          limit,
          query,
          page,
          preference: repo.issueSourcePreference,
          connectionId: getRepoRoutingConnectionId(repo),
          noCache,
          skipExhausted: options.skipExhausted,
          localGitOptions: localGitArgs[0]
        }),
      { wake: options.wakeWslDistro === true }
    )
  }

  async listRepoWorkItemsBatch(
    repoSelector: string,
    queries: string[],
    limit?: number,
    page?: number,
    noCache?: boolean,
    /** A client's Tasks Refresh, search or single-repo open; anything else is passive. */
    options: { wakeWslDistro?: boolean } = {}
  ): Promise<ListWorkItemsBatchResult<MainWorkItem>> {
    const repo = await this.deps.resolveRepo(repoSelector)
    const localGitArgs = this.deps.getLocalGitArgs(repo)
    return readGitHubRepoPathUnlessWslStopped(
      repo.path,
      localGitArgs[0]?.wslDistro,
      () =>
        listWorkItemQueries({
          repoPath: repo.path,
          queries,
          limit,
          page,
          preference: repo.issueSourcePreference,
          connectionId: getRepoRoutingConnectionId(repo),
          noCache,
          localGitOptions: localGitArgs[0]
        }),
      { wake: options.wakeWslDistro === true }
    )
  }

  async listRepoIssues(
    repoSelector: string,
    limit?: number
  ): Promise<Awaited<ReturnType<typeof listIssues>>['items']> {
    const repo = await this.deps.resolveRepo(repoSelector)
    const localGitArgs = this.deps.getLocalGitArgs(repo)
    // No client marks this a user act, so it never starts a stopped WSL distro.
    const result = await readGitHubRepoPathUnlessWslStopped(
      repo.path,
      localGitArgs[0]?.wslDistro,
      () =>
        listIssues(
          repo.path,
          limit,
          repo.issueSourcePreference,
          getRepoRoutingConnectionId(repo),
          ...localGitArgs
        ),
      { retryStartsIt: false }
    )
    return result.items
  }

  async getRepoWorkItem(
    repoSelector: string,
    number: number,
    type?: 'issue' | 'pr'
  ): Promise<Awaited<ReturnType<typeof getWorkItem>>> {
    const repo = await this.deps.resolveRepo(repoSelector)
    return getWorkItem(
      repo.path,
      number,
      type,
      getRepoRoutingConnectionId(repo),
      this.deps.getLocalGitArgs(repo)[0] ?? {},
      repo.issueSourcePreference,
      { rejectOnFailure: true }
    )
  }

  async getRepoWorkItemByOwnerRepo(
    repoSelector: string,
    ownerRepo: { owner: string; repo: string; host?: string },
    number: number,
    type: 'issue' | 'pr',
    options: { preview?: boolean; speculative?: boolean; omitMergeSettings?: boolean } = {}
  ): Promise<Awaited<ReturnType<typeof getWorkItemByOwnerRepo>>> {
    const repo = await this.deps.resolveRepo(repoSelector)
    return getWorkItemByOwnerRepo(
      repo.path,
      ownerRepo,
      number,
      type,
      getRepoRoutingConnectionId(repo),
      this.deps.getLocalGitArgs(repo)[0],
      options
    )
  }

  async getRepoWorkItemDetails(
    repoSelector: string,
    number: number,
    type?: 'issue' | 'pr',
    ownerRepo?: GitHubOwnerRepo,
    canonical?: boolean,
    expectedGhAccount?: GhAccountBinding | null
  ): Promise<Awaited<ReturnType<typeof getWorkItemDetails>>> {
    const repo = await this.deps.resolveRepo(repoSelector)
    const args = [
      repo.path,
      number,
      type,
      getRepoRoutingConnectionId(repo),
      this.deps.getLocalGitArgs(repo)[0] ?? {},
      repo.issueSourcePreference,
      ownerRepo,
      canonical === true
    ] as const
    return expectedGhAccount === undefined
      ? getWorkItemDetails(...args)
      : getWorkItemDetails(...args, expectedGhAccount)
  }

  /** The GitHub repo the project's issues live in, by its issue source setting; null when unknown. */
  async getRepoIssueSource(
    repoSelector: RuntimeRepoSelector,
    preference?: IssueSourcePreference,
    confirmNoGitHubRemote = false
  ): Promise<GitHubOwnerRepo | 'no-github-remote' | null> {
    const repo = await this.deps.resolveRepo(repoSelector)
    const options = { ...this.deps.getLocalGitArgs(repo)[0], admissionTier: 'background' as const }
    await assertWslUncPathRunning(repo.path, options.wslDistro)
    const connectionId = getRepoRoutingConnectionId(repo)
    // One config-checked listing supplies both the selected URL and evidence of absence.
    const output =
      confirmNoGitHubRemote && !connectionId
        ? await readCachedRemoteVerbose(repo.path, options)
        : undefined
    const { source } = await resolveIssueGitHubApiRepositorySource(
      repo.path,
      preference ?? repo.issueSourcePreference,
      connectionId,
      options,
      {
        requireVerifiedProbe: true,
        remoteSnapshot:
          output === undefined
            ? undefined
            : {
                urls: parseGitRemoteFetchUrls(output),
                standIn: deriveOriginStandInRemoteName(output)
              }
      }
    )
    if (!source && output !== undefined) {
      const remotes = parseGitRemoteVerboseOutput(output)
      const excluded =
        remotes.length > 0 &&
        remotes.every(({ url }) => {
          if (isLocalFilesystemRemote(url) || !url.includes(':') || /^file:\/\//i.test(url)) {
            return true
          }
          // An SSH alias can point at an entirely different host.
          if (!/^https?:\/\//i.test(url)) {
            return false
          }
          const host = normalizeGitRemoteUrl(url)?.split('/')[0]
          const forge = host && getPublicForgeProviderForHost(host)
          return forge && forge !== 'github'
        })
      if (!output.trim() || excluded) {
        return 'no-github-remote'
      }
    }
    return source
  }

  async countRepoWorkItems(
    repoSelector: string,
    query?: string,
    options: { wakeWslDistro?: boolean } = {}
  ): Promise<number> {
    const repo = await this.deps.resolveRepo(repoSelector)
    const localGitArgs = this.deps.getLocalGitArgs(repo)
    return readGitHubRepoPathUnlessWslStopped(
      repo.path,
      localGitArgs[0]?.wslDistro,
      () =>
        countWorkItems(
          repo.path,
          query,
          repo.issueSourcePreference,
          getRepoRoutingConnectionId(repo),
          ...localGitArgs
        ),
      { wake: options.wakeWslDistro === true }
    )
  }

  async listRepoLabels(
    repoSelector: string,
    ownerRepo?: GitHubOwnerRepo,
    expectedGhAccount?: GhAccountBinding | null,
    includeColors?: boolean
  ): Promise<Awaited<ReturnType<typeof listLabels>>> {
    const repo = await this.deps.resolveRepo(repoSelector)
    return listLabels(
      repo.path,
      repo.issueSourcePreference,
      getRepoRoutingConnectionId(repo),
      this.deps.getLocalGitArgs(repo)[0] ?? {},
      ownerRepo,
      expectedGhAccount,
      includeColors === true
    )
  }

  async listRepoAssignableUsers(
    repoSelector: string,
    ownerRepo?: GitHubOwnerRepo,
    expectedGhAccount?: GhAccountBinding | null
  ): Promise<Awaited<ReturnType<typeof listAssignableUsers>>> {
    const repo = await this.deps.resolveRepo(repoSelector)
    if (expectedGhAccount !== undefined) {
      return listAssignableUsers(
        repo.path,
        repo.issueSourcePreference,
        getRepoRoutingConnectionId(repo),
        this.deps.getLocalGitArgs(repo)[0] ?? {},
        ownerRepo,
        expectedGhAccount
      )
    }
    return ownerRepo
      ? listAssignableUsers(
          repo.path,
          repo.issueSourcePreference,
          getRepoRoutingConnectionId(repo),
          this.deps.getLocalGitArgs(repo)[0] ?? {},
          ownerRepo
        )
      : listAssignableUsers(
          repo.path,
          repo.issueSourcePreference,
          getRepoRoutingConnectionId(repo),
          ...this.deps.getLocalGitArgs(repo)
        )
  }

  getGitHubRateLimit(options?: {
    force?: boolean
  }): Promise<Awaited<ReturnType<typeof getRateLimit>>> {
    return getRateLimit(options)
  }

  async listGitHubBindableAccounts(
    repoSelector: string,
    options?: { refreshCapability?: boolean }
  ): Promise<Awaited<ReturnType<typeof listGhAccountBindingInventory>>> {
    const repo = await this.deps.resolveRepo(repoSelector)
    const localGitOptions = this.deps.getLocalGitArgs(repo)[0] ?? {}
    const requiredHost = await resolveGhAccountRequiredHost(repo, localGitOptions)
    return listGhAccountBindingInventory(localGitOptions, {
      refreshCapability: options?.refreshCapability === true,
      ...(requiredHost ? { requiredHost } : {})
    })
  }

  async validateGitHubAccountBinding(
    repoSelector: string,
    binding: { host: string; user: string }
  ): Promise<Awaited<ReturnType<typeof validateGhAccountBinding>>> {
    const repo = await this.deps.resolveRepo(repoSelector)
    const localGitOptions = this.deps.getLocalGitArgs(repo)[0] ?? {}
    const requiredHost = await resolveGhAccountRequiredHost(repo, localGitOptions)
    return validateGhAccountBinding(binding, localGitOptions, requiredHost ? { requiredHost } : {})
  }
}
