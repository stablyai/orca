import { GiteaRequestError, requestJsonAtBase } from './api-request'
import { giteaApiBaseUrlForRepo } from './auth-config'
import { trimmedGiteaText, type RawGiteaPullRequest } from './pull-request-summary'
import { getGiteaRepoRef, type GiteaRepoRef } from './repository-ref'

export type GiteaLocalGitOptions = { wslDistro?: string }

export type ResolvedGiteaPrRepo = {
  repo: GiteaRepoRef
  apiBase: string
  /** `owner/repo`, each segment encoded, ready to drop into an API path. */
  repoPath: string
}

/** The repository a read addresses: its remote's owner/repo and the API base that serves it, or null for no Gitea remote. */
export async function resolveGiteaPrRepo(
  repoPath: string,
  connectionId?: string | null,
  localGitOptions: GiteaLocalGitOptions = {}
): Promise<ResolvedGiteaPrRepo | null> {
  const repo = await getGiteaRepoRef(repoPath, connectionId, localGitOptions)
  if (!repo) {
    return null
  }
  return {
    repo,
    apiBase: await giteaApiBaseUrlForRepo(repo),
    repoPath: `${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}`
  }
}

export async function readGiteaPrHeadSha(
  resolved: ResolvedGiteaPrRepo,
  pullsPath: string,
  timeoutMs: number
): Promise<{ found: true; headSha: string | null } | { found: false }> {
  const raw = await requestJsonAtBase<RawGiteaPullRequest>(
    resolved.apiBase,
    pullsPath,
    { timeoutMs, allowNotFound: true },
    true
  )
  if (!raw) {
    return { found: false }
  }
  return { found: true, headSha: trimmedGiteaText(raw.head?.sha) }
}

/** Throws HTTP 409 when the PR head no longer matches the expected revision. */
export function assertGiteaPrHeadMatches(
  expectedHeadSha: string | null,
  actualHeadSha: string | null
): void {
  const expected = expectedHeadSha?.toLowerCase() ?? null
  const actual = actualHeadSha?.toLowerCase() ?? null
  if (expected !== actual) {
    throw new GiteaRequestError(
      'The pull request received new commits. Refresh to view the latest changes.',
      409
    )
  }
}

export function clampGiteaPage(value: number | undefined, fallback: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 1) {
    return fallback
  }
  return Math.min(Math.floor(value), max)
}

export type GiteaPage<T> = { list: T[]; hasMore?: boolean; totalCount?: number }

/**
 * Reads a list to its end or to `maxPages`. A page that fails ends the walk and flags the result,
 * so a missing tail never reads as a complete list.
 */
export async function readGiteaPages<T>(
  read: (page: number) => Promise<GiteaPage<T> | null>,
  pageSize: number,
  maxPages: number
): Promise<{ items: T[]; incomplete: boolean }> {
  const items: T[] = []
  for (let page = 1; page <= maxPages; page++) {
    let result: GiteaPage<T> | null
    try {
      result = await read(page)
    } catch {
      return { items, incomplete: true }
    }
    if (!result || !Array.isArray(result.list)) {
      return { items, incomplete: true }
    }
    items.push(...result.list)
    // Why the length fallback: a server that sent no Link header still paged, and a short page is its end.
    if (!(result.hasMore ?? result.list.length >= pageSize)) {
      return { items, incomplete: false }
    }
  }
  // Every page so far said more was coming, so the cap left a tail behind.
  return { items, incomplete: true }
}
