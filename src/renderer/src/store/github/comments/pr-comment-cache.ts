import type { GitHubCommentResult, PRComment } from '#shared/github/comments/comment-types'
import { getGitHubRepoCacheKey } from '#shared/github/cache/github-cache-key'
import type { GitHubRepositoryIdentity } from '#shared/github/repositories/repository-identity'
import type { Repo } from '#shared/repository/repo-types'
import { prCommentsCacheSuffix } from '../cache/cache-identity'
import type { CacheEntry } from '../cache/cache-model'
import { isFresh, withBoundedCacheEntry } from '../cache/cache-policy'

function commentTimestamp(comment: PRComment): number {
  const timestamp = new Date(comment.createdAt).getTime()
  return Number.isFinite(timestamp) ? timestamp : 0
}

export function mergePRCommentIntoList(
  comments: readonly PRComment[] | null | undefined,
  incoming: PRComment
): PRComment[] {
  const byId = new Map<number, PRComment>()
  for (const comment of comments ?? []) {
    byId.set(comment.id, comment)
  }
  const previous = byId.get(incoming.id)
  byId.set(incoming.id, {
    ...previous,
    ...incoming,
    bodyImageUrls: incoming.bodyImageUrls,
    threadId: incoming.threadId ?? previous?.threadId,
    path: incoming.path ?? previous?.path,
    line: incoming.line ?? previous?.line,
    startLine: incoming.startLine ?? previous?.startLine,
    isResolved: incoming.isResolved ?? previous?.isResolved,
    isOutdated: incoming.isOutdated ?? previous?.isOutdated
  })
  return Array.from(byId.values()).sort((a, b) => commentTimestamp(a) - commentTimestamp(b))
}

export function recordUncachedPostedPRComment(
  cache: Record<string, CacheEntry<PRComment[]>>,
  cacheKey: string,
  comment: PRComment
): Record<string, CacheEntry<PRComment[]>> {
  return withBoundedCacheEntry(cache, cacheKey, {
    data: mergePRCommentIntoList(cache[cacheKey]?.data, comment),
    fetchedAt: Date.now()
  })
}

export function clearUncachedPostedPRComment(
  cache: Record<string, CacheEntry<PRComment[]>>,
  cacheKey: string
): Record<string, CacheEntry<PRComment[]>> {
  if (cache[cacheKey] === undefined) {
    return cache
  }
  const next = { ...cache }
  delete next[cacheKey]
  return next
}

export function patchUncachedPostedPRComment(
  cache: Record<string, CacheEntry<PRComment[]>>,
  cacheKey: string,
  updater: (entries: PRComment[]) => PRComment[]
): Record<string, CacheEntry<PRComment[]>> {
  const entry = cache[cacheKey]
  if (!entry?.data) {
    return cache
  }
  const nextData = updater(entry.data)
  if (nextData === entry.data) {
    return cache
  }
  if (nextData.length === 0) {
    return clearUncachedPostedPRComment(cache, cacheKey)
  }
  return {
    ...cache,
    [cacheKey]: { ...entry, data: nextData }
  }
}

export function readFreshUncachedPostedPRComments(
  cache: Record<string, CacheEntry<PRComment[]>>,
  cacheKey: string
): PRComment[] | undefined {
  if (!cacheKey) {
    return undefined
  }
  const entry = cache[cacheKey]
  return isFresh(entry) ? (entry.data ?? undefined) : undefined
}

export function mergeMissingPRComments(
  existing: PRComment[] | null | undefined,
  incoming: PRComment[] | undefined
): PRComment[] | null {
  const base = existing && existing.length > 0 ? existing : null
  if (!incoming || incoming.length === 0) {
    return base
  }
  if (!base) {
    return incoming
  }
  const existingIds = new Set(base.map((comment) => comment.id))
  const missing = incoming.filter((comment) => !existingIds.has(comment.id))
  if (missing.length === 0) {
    return base
  }
  return [...base, ...missing].sort((a, b) => commentTimestamp(a) - commentTimestamp(b))
}

export function githubPRCommentsCacheKey(
  repo: Pick<Repo, 'path' | 'id' | 'connectionId' | 'executionHostId'>,
  prNumber: number,
  prRepo?: GitHubRepositoryIdentity | null
): string {
  return getGitHubRepoCacheKey(
    repo.path,
    repo.id,
    prCommentsCacheSuffix(prNumber, prRepo),
    null,
    repo.connectionId,
    repo.executionHostId,
    true
  )
}

export function hasUsableCommentPayload(result: GitHubCommentResult): result is {
  ok: true
  comment: PRComment
} {
  return (
    result.ok &&
    typeof result.comment?.id === 'number' &&
    Number.isSafeInteger(result.comment.id) &&
    result.comment.id > 0 &&
    typeof result.comment.body === 'string' &&
    typeof result.comment.createdAt === 'string'
  )
}
