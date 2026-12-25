import type { GitHubIssueOrPRLink, RepoSlug } from '../../../../../shared/github/repositories/links'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  getGitHubRuntimeRepoId,
  getGitHubSourceRuntimeTarget
} from '@/lib/work-items/github/github-source-runtime-context'
import { resolveRepositoryUpstreamLive } from '@/runtime/repository-github/repository-icon-github'
import {
  githubRepoIdentityKey,
  repoUpstreamIdentityKey
} from '../../../../../shared/github/repositories/repository-identity-key'
import {
  getTaskSourceCacheScope,
  type TaskSourceContext
} from '../../../../../shared/work-items/task-source-context'
import type { RepoOption, RepoSlugTarget } from '../name-field/smart-workspace-name-field-model'

export function sameSlug(left: RepoSlug, right: RepoSlug): boolean {
  return githubRepoIdentityKey(left) === githubRepoIdentityKey(right)
}

function upstreamMatchesSlug(
  upstream: RepoOption['upstream'],
  origin: RepoSlug,
  slug: RepoSlug
): boolean {
  return (
    repoUpstreamIdentityKey({ upstream }, githubRepoIdentityKey(origin)) ===
    githubRepoIdentityKey(slug)
  )
}

/** A contributor clone keeps its fork as `origin`, so its parent's links are the same project's. */
export async function selectedRepoUpstreamMatchesSlug(
  repo: RepoOption,
  origin: RepoSlug,
  slug: RepoSlug,
  sourceContext: TaskSourceContext | null | undefined,
  { wake }: { wake: boolean }
): Promise<boolean> {
  // The live read may start a stopped WSL distro, so only the user's paste asks for it.
  const upstream =
    repo.upstream === undefined && wake
      ? await resolveRepositoryUpstreamLive(
          getGitHubSourceRuntimeTarget(sourceContext),
          repo
        ).catch(() => null)
      : repo.upstream
  return upstreamMatchesSlug(upstream, origin, slug)
}

/** `wake`: the user's own repo (selected or just added), whose stopped WSL distro this may start. */
export async function getRepoSlugCached(
  repo: Pick<RepoOption, 'id' | 'path'>,
  sourceContext: TaskSourceContext | null | undefined,
  cache: Map<string, RepoSlug>,
  { wake = false }: { wake?: boolean } = {}
): Promise<RepoSlug | null> {
  const cacheKey = sourceContext
    ? `${getTaskSourceCacheScope(sourceContext)}\0${repo.path}`
    : `local:${repo.id}\0${repo.path}`
  if (cache.has(cacheKey)) {
    return cache.get(cacheKey) ?? null
  }
  try {
    const target = getGitHubSourceRuntimeTarget(sourceContext)
    const slug =
      target.kind === 'environment'
        ? await callRuntimeRpc(
            target,
            'github.repoSlug',
            { repo: getGitHubRuntimeRepoId(sourceContext, repo.id) },
            { timeoutMs: 30_000 }
          )
        : await window.api.gh.repoSlug({
            repoPath: repo.path,
            repoId: repo.id,
            ...(wake ? { wakeWslDistro: true } : {})
          })
    if (slug) {
      cache.set(cacheKey, slug)
    }
    return slug
  } catch {
    return null
  }
}

/** Scans every project unasked, so a stopped WSL distro's project is skipped, never started. */
export async function findMatchingRepoForSlug(
  targets: readonly RepoSlugTarget[],
  { slug, type }: Pick<GitHubIssueOrPRLink, 'slug' | 'type'>,
  cache: Map<string, RepoSlug>
): Promise<RepoSlugTarget | null> {
  let forkTarget: RepoSlugTarget | null = null
  for (const target of targets) {
    const candidate = await getRepoSlugCached(target.repo, target.sourceContext, cache)
    if (candidate && sameSlug(candidate, slug)) {
      return target
    }
    // A saved upstream does not prove the fork's checkout fetches PRs from its parent.
    if (
      type === 'issue' &&
      !forkTarget &&
      candidate &&
      upstreamMatchesSlug(target.repo.upstream, candidate, slug)
    ) {
      forkTarget = target
    }
  }
  return forkTarget
}
