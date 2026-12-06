import { resolveRepoSlug } from '@/lib/workspace/catalog/repo-slug-index'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { GitHubWorkItem } from '../../../../../../shared/github/work-items/work-item-types'
import type { ViewerPullRequestsResult } from '../../../../../../shared/github/work-items/viewer-pull-requests'
import {
  githubHostFromIdentityKey,
  githubRepoIdentityKey,
  repoUpstreamIdentityKey
} from '../../../../../../shared/github/repositories/repository-identity-key'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toRuntimeExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { parseWslUncPath } from '../../../../../../shared/file-access/wsl-paths'

export type ViewerPullRequestAccount = {
  key: string
  /** The project whose GitHub account, host and runtime the search runs as. */
  repo: Repo
  host: string
  /** Bound login; null means the runtime's active gh account for the host. */
  login: string | null
  runtimeEnvironmentId: string | null
}

export type ViewerPullRequestAccountPlan = {
  accounts: ViewerPullRequestAccount[]
  /** Projects by origin and upstream identity, so a result in an added repo opens as that project. */
  projectsBySlug: ReadonlyMap<string, readonly Repo[]>
}

function runtimeEnvironmentIdOf(repo: Repo): string | null {
  const host = parseExecutionHostId(getRepoExecutionHostId(repo))
  return host?.kind === 'runtime' ? host.environmentId : null
}

/** One search per distinct account: paired server or WSL distro, GitHub host, and bound login. */
export async function planViewerPullRequestAccounts(
  repos: readonly Repo[]
): Promise<ViewerPullRequestAccountPlan> {
  const resolved = await Promise.all(
    repos.map(async (repo) => ({ repo, slug: await resolveRepoSlug(repo) }))
  )
  const accounts = new Map<string, ViewerPullRequestAccount>()
  const projectsBySlug = new Map<string, Repo[]>()
  for (const { repo, slug } of resolved) {
    if (!slug) {
      continue
    }
    for (const key of new Set([slug, repoUpstreamIdentityKey(repo, slug) ?? slug])) {
      projectsBySlug.set(key, [...(projectsBySlug.get(key) ?? []), repo])
    }
    const host = githubHostFromIdentityKey(slug) ?? 'github.com'
    const runtimeEnvironmentId = runtimeEnvironmentIdOf(repo)
    // SSH projects run gh on this desktop; only paired servers and WSL distros have their own login.
    const runtime = runtimeEnvironmentId
      ? `runtime:${runtimeEnvironmentId}`
      : (parseWslUncPath(repo.path)?.distro.toLowerCase() ?? 'desktop')
    const login = repo.ghAccount?.user ?? null
    const key = JSON.stringify([runtime, host, login])
    if (!accounts.has(key)) {
      accounts.set(key, { key, repo, host, login, runtimeEnvironmentId })
    }
  }
  return { accounts: [...accounts.values()], projectsBySlug }
}

export type ViewerPullRequestAccountPage = {
  account: ViewerPullRequestAccount
  result: ViewerPullRequestsResult
}

/** Merge each account's page: one row per pull request, newest first. A row in an added project
 *  carries that project's id; any other row has an empty repoId and the searching runtime's host. */
export function mergeViewerPullRequestRows(
  pages: readonly ViewerPullRequestAccountPage[],
  projectsBySlug: ViewerPullRequestAccountPlan['projectsBySlug']
): GitHubWorkItem[] {
  const rows = new Map<string, GitHubWorkItem>()
  for (const { account, result } of pages) {
    for (const item of result.items) {
      if (!item.prRepo) {
        continue
      }
      const slug = githubRepoIdentityKey(item.prRepo)
      const key = `${slug}#${item.number}`
      if (rows.has(key)) {
        continue
      }
      const candidates = projectsBySlug.get(slug) ?? []
      const project =
        candidates.find((repo) => runtimeEnvironmentIdOf(repo) === account.runtimeEnvironmentId) ??
        candidates[0] ??
        null
      rows.set(key, {
        ...item,
        repoId: project?.id ?? '',
        repoHostId: project
          ? getRepoExecutionHostId(project)
          : account.runtimeEnvironmentId
            ? toRuntimeExecutionHostId(account.runtimeEnvironmentId)
            : LOCAL_EXECUTION_HOST_ID
      })
    }
  }
  return [...rows.values()].sort(
    (left, right) => createdAtMs(right) - createdAtMs(left) || right.number - left.number
  )
}

function createdAtMs(item: Pick<GitHubWorkItem, 'createdAt' | 'updatedAt'>): number {
  const created = Date.parse(item.createdAt ?? item.updatedAt)
  return Number.isNaN(created) ? 0 : created
}
