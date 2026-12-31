import { errorMessage } from '#shared/errors/error-message'
import { getRepoRoutingConnectionId } from '#shared/execution-host/execution-host'
import type { GitHubRepositoryIdentity as OwnerRepo } from '#shared/github/repositories/repository-identity'
import {
  githubRepoIdentityKey,
  isDefaultGitHubHost
} from '#shared/github/repositories/repository-identity-key'
import type {
  GitHubTaskCacheState,
  PrefetchGitHubTasksRepoResult,
  PrefetchGitHubTasksResult
} from '#shared/github/work-items/github-task-cache-types'
import { isGitRepoKind } from '#shared/repository/repo-kind'
import type { Repo } from '#shared/repository/repo-types'
import { prefetchGitHubRepoIssues } from '../../../github/client/list/prefetch-work-items'
import { resolveIssueGitHubApiRepositorySource } from '../../../github/repositories/github-api-repository'
import { isGitHubHostAuthenticated } from '../../../github/repositories/github-enterprise-repository'
import { readGitHubRepoPathUnlessWslStopped } from '../../../github/repositories/github-repo-routing'
import { resolveAccountScopeForExecution } from '../../../github/work-item-cache/github-task-cache-service'
import type { LocalProjectGhExecOptions } from '../../../workspaces/execution-host/project-runtime-git-options'
import type { RuntimeRepoSelector } from '../../workspaces/catalog/runtime-repo-selector'

type LocalGitArgs = [] | [LocalProjectGhExecOptions]

type PrefetchGitHubTasksDeps = {
  listRepos: () => readonly Repo[]
  resolveRepo: (selector: RuntimeRepoSelector) => Promise<Repo>
  getLocalGitArgs: (repo: Repo) => LocalGitArgs
}

export type PrefetchGitHubTasksParams = {
  repos?: string[]
  all?: boolean
  state?: GitHubTaskCacheState
  limit?: number
  forceRefresh?: boolean
}

type ResolvedTarget =
  | {
      kind: 'ready'
      repoId?: string
      repoName?: string
      repoPath: string
      ownerRepo: OwnerRepo
      connectionId?: string | null
      localGitOptions?: LocalProjectGhExecOptions
      dedupeKey: string
    }
  | { kind: 'done'; result: PrefetchGitHubTasksRepoResult }

const PREFETCH_CONCURRENCY = 2
const OWNER_OR_REPO_SEGMENT = /^[A-Za-z0-9_.-]+$/
const HOST_SEGMENT = /^[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/

function parseExplicitGitHubSlug(raw: string): OwnerRepo | null {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.includes(':') || trimmed.includes('\\') || trimmed.includes('..')) {
    return null
  }
  const parts = trimmed.split('/')
  if (parts.length === 2) {
    const [owner, repo] = parts
    if (!OWNER_OR_REPO_SEGMENT.test(owner) || !OWNER_OR_REPO_SEGMENT.test(repo)) {
      return null
    }
    return { owner, repo, host: 'github.com' }
  }
  if (parts.length === 3) {
    const [host, owner, repo] = parts
    if (
      !HOST_SEGMENT.test(host) ||
      !OWNER_OR_REPO_SEGMENT.test(owner) ||
      !OWNER_OR_REPO_SEGMENT.test(repo)
    ) {
      return null
    }
    return { host: host.toLowerCase(), owner, repo }
  }
  return null
}

function sameSlug(left: OwnerRepo, right: OwnerRepo, matchHost: boolean): boolean {
  if (
    left.owner.toLowerCase() !== right.owner.toLowerCase() ||
    left.repo.toLowerCase() !== right.repo.toLowerCase()
  ) {
    return false
  }
  if (!matchHost) {
    return true
  }
  const leftHost = left.host?.toLowerCase() ?? 'github.com'
  const rightHost = right.host?.toLowerCase() ?? 'github.com'
  return leftHost === rightHost
}

async function resolveRegisteredRepoTarget(
  deps: PrefetchGitHubTasksDeps,
  repo: Repo,
  state: GitHubTaskCacheState,
  wakeWslDistro: boolean
): Promise<ResolvedTarget> {
  if (!isGitRepoKind(repo)) {
    return {
      kind: 'done',
      result: {
        repoId: repo.id,
        repoName: repo.displayName,
        repoPath: repo.path,
        ownerRepo: null,
        state,
        status: 'skipped',
        issueCount: 0
      }
    }
  }
  try {
    const localGitOptions = deps.getLocalGitArgs(repo)[0]
    const connectionId = getRepoRoutingConnectionId(repo)
    const resolved = await readGitHubRepoPathUnlessWslStopped(
      repo.path,
      localGitOptions?.wslDistro,
      () =>
        resolveIssueGitHubApiRepositorySource(
          repo.path,
          repo.issueSourcePreference,
          connectionId,
          localGitOptions
        ),
      { wake: wakeWslDistro }
    )
    if (!resolved.source) {
      return {
        kind: 'done',
        result: {
          repoId: repo.id,
          repoName: repo.displayName,
          repoPath: repo.path,
          ownerRepo: null,
          state,
          status: 'skipped',
          issueCount: 0
        }
      }
    }
    const accountScope =
      (await resolveAccountScopeForExecution({
        ownerRepo: resolved.source,
        connectionId,
        wslDistro: localGitOptions?.wslDistro,
        ghAccount: localGitOptions?.ghAccount
      })) ?? `uncached:${connectionId ?? localGitOptions?.wslDistro ?? 'local'}`
    return {
      kind: 'ready',
      repoId: repo.id,
      repoName: repo.displayName,
      repoPath: repo.path,
      ownerRepo: resolved.source,
      connectionId,
      localGitOptions,
      dedupeKey: `${accountScope}\u0000${githubRepoIdentityKey(resolved.source)}`
    }
  } catch (error) {
    return {
      kind: 'done',
      result: {
        repoId: repo.id,
        repoName: repo.displayName,
        repoPath: repo.path,
        ownerRepo: null,
        state,
        status: 'failed',
        issueCount: 0,
        error: errorMessage(error)
      }
    }
  }
}

async function resolveExplicitSelector(
  deps: PrefetchGitHubTasksDeps,
  selector: string,
  state: GitHubTaskCacheState
): Promise<ResolvedTarget> {
  const registered = await deps.resolveRepo(selector).catch(() => null)
  if (registered) {
    return resolveRegisteredRepoTarget(deps, registered, state, true)
  }

  const slug = parseExplicitGitHubSlug(selector)
  if (!slug) {
    return {
      kind: 'done',
      result: {
        ownerRepo: null,
        state,
        status: 'failed',
        issueCount: 0,
        error: `Repository not found and not a valid owner/repo slug: ${selector}`
      }
    }
  }

  const explicitHost = selector.trim().split('/').length === 3
  for (const candidate of deps.listRepos()) {
    if (!isGitRepoKind(candidate)) {
      continue
    }
    const resolved = await resolveRegisteredRepoTarget(deps, candidate, state, false)
    if (resolved.kind === 'ready' && sameSlug(resolved.ownerRepo, slug, explicitHost)) {
      return resolved
    }
  }

  if (slug.host && !isDefaultGitHubHost(slug.host)) {
    const authenticated = await isGitHubHostAuthenticated(slug.host, process.cwd(), null, {})
    if (!authenticated) {
      return {
        kind: 'done',
        result: {
          ownerRepo: slug,
          state,
          status: 'failed',
          issueCount: 0,
          error: `GitHub host ${slug.host} is not authenticated on this Orca host.`
        }
      }
    }
  }

  const accountScope =
    (await resolveAccountScopeForExecution({ ownerRepo: slug })) ?? 'uncached:local'
  return {
    kind: 'ready',
    repoPath: process.cwd(),
    ownerRepo: slug,
    dedupeKey: `${accountScope}\u0000${githubRepoIdentityKey(slug)}`
  }
}

async function executeTargets(
  targets: readonly ResolvedTarget[],
  state: GitHubTaskCacheState,
  limit: number | undefined,
  forceRefresh: boolean
): Promise<PrefetchGitHubTasksRepoResult[]> {
  const results: PrefetchGitHubTasksRepoResult[] = []
  const seenKeys = new Set<string>()
  const queue: { index: number; target: Extract<ResolvedTarget, { kind: 'ready' }> }[] = []

  for (const target of targets) {
    if (target.kind === 'done') {
      results.push(target.result)
      continue
    }
    if (seenKeys.has(target.dedupeKey)) {
      continue
    }
    seenKeys.add(target.dedupeKey)
    const index = results.length
    results.push({
      ...(target.repoId ? { repoId: target.repoId } : {}),
      ...(target.repoName ? { repoName: target.repoName } : {}),
      repoPath: target.repoPath,
      ownerRepo: target.ownerRepo,
      state,
      status: 'skipped',
      issueCount: 0
    })
    queue.push({ index, target })
  }

  let cursor = 0
  const workerCount = Math.min(PREFETCH_CONCURRENCY, queue.length)
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (cursor < queue.length) {
        const current = queue[cursor]
        cursor += 1
        const { index, target } = current
        try {
          const warmed = await prefetchGitHubRepoIssues({
            repoPath: target.repoPath,
            ownerRepo: target.ownerRepo,
            state,
            limit,
            connectionId: target.connectionId,
            localGitOptions: target.localGitOptions,
            forceRefresh
          })
          results[index] = {
            ...(target.repoId ? { repoId: target.repoId } : {}),
            ...(target.repoName ? { repoName: target.repoName } : {}),
            ...(target.repoId ? { repoPath: target.repoPath } : {}),
            ownerRepo: target.ownerRepo,
            state,
            status: 'prefetched',
            issueCount: warmed.issueCount,
            fetchedAt: warmed.fetchedAt
          }
        } catch (error) {
          results[index] = {
            ...(target.repoId ? { repoId: target.repoId } : {}),
            ...(target.repoName ? { repoName: target.repoName } : {}),
            ...(target.repoId ? { repoPath: target.repoPath } : {}),
            ownerRepo: target.ownerRepo,
            state,
            status: 'failed',
            issueCount: 0,
            error: errorMessage(error)
          }
        }
      }
    })
  )
  return results
}

export async function prefetchGitHubTasks(
  deps: PrefetchGitHubTasksDeps,
  params: PrefetchGitHubTasksParams
): Promise<PrefetchGitHubTasksResult> {
  const state: GitHubTaskCacheState = params.state ?? 'open'
  const forceRefresh = params.forceRefresh ?? true
  const requestedRepos = params.repos ?? []
  if (!params.all && requestedRepos.length === 0) {
    throw new Error('Specify repos or all: true to prefetch GitHub tasks.')
  }

  const targets = params.all
    ? await Promise.all(
        deps.listRepos().map((repo) => resolveRegisteredRepoTarget(deps, repo, state, false))
      )
    : await Promise.all(
        requestedRepos.map((selector) => resolveExplicitSelector(deps, selector, state))
      )

  const repos = await executeTargets(targets, state, params.limit, forceRefresh)
  let prefetchedRepos = 0
  let skippedRepos = 0
  let failedRepos = 0
  let totalIssues = 0
  for (const entry of repos) {
    if (entry.status === 'prefetched') {
      prefetchedRepos += 1
      totalIssues += entry.issueCount
    } else if (entry.status === 'skipped') {
      skippedRepos += 1
    } else {
      failedRepos += 1
    }
  }
  return {
    state,
    prefetchedRepos,
    skippedRepos,
    failedRepos,
    totalIssues,
    repos
  }
}
