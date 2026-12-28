import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '#shared/github/repositories/repository-identity'
import type {
  GitHubPRFile,
  GitHubPRFileContents
} from '#shared/github/pull-requests/pull-request-types'
import {
  type TaskSourceContext,
  getTaskSourceCacheScope
} from '#shared/work-items/task-source-context'
import { githubRepoIdentityKey } from '#shared/github/repositories/repository-identity-key'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  getGitHubRuntimeRepoId,
  getGitHubSourceRuntimeHost
} from '@/lib/work-items/github/github-source-runtime-context'
import {
  PR_FILE_CONTENT_CACHE_MAX_BYTES,
  getRetainedPRFileContentsByteCount
} from './pr-file-content-size'

// Bounded so opening many PR files can't grow the cache without limit.
const PR_FILE_CONTENT_CACHE_MAX = 64

type PRFileContentCacheEntry = {
  value: Promise<GitHubPRFileContents> | GitHubPRFileContents
  byteCount: number
}

type PRFileContentRequestArgs = {
  repoPath: string
  repoId: string
  sourceContext?: TaskSourceContext | null
  prNumber: number
  prRepo?: GitHubOwnerRepo | null
  file: GitHubPRFile
  headSha: string
  baseSha: string
  /** A Reload or expand click; kept out of the cache key. */
  wakeWslDistro?: boolean
}

function getPRFileContentCacheKey(args: PRFileContentRequestArgs): string {
  const repositoryKey = args.repoId ? `repo:${args.repoId}` : `path:${args.repoPath}`
  const sourceKey =
    args.sourceContext?.provider === 'github'
      ? `source:${getTaskSourceCacheScope(args.sourceContext)}`
      : 'source:local'
  return [
    repositoryKey,
    sourceKey,
    args.prNumber,
    args.prRepo ? githubRepoIdentityKey(args.prRepo) : '',
    args.file.path,
    args.file.oldPath ?? '',
    args.file.status,
    args.headSha,
    args.baseSha
  ].join('\0')
}

function requestPRFileContents(args: PRFileContentRequestArgs): Promise<GitHubPRFileContents> {
  const runtimeHost = getGitHubSourceRuntimeHost(args.sourceContext)
  return runtimeHost
    ? callRuntimeRpc(
        { kind: 'environment', environmentId: runtimeHost.environmentId },
        'github.prFileContents',
        {
          repo: getGitHubRuntimeRepoId(args.sourceContext, args.repoId),
          prNumber: args.prNumber,
          prRepo: args.prRepo ?? null,
          path: args.file.path,
          oldPath: args.file.oldPath,
          status: args.file.status,
          headSha: args.headSha,
          baseSha: args.baseSha
        },
        { timeoutMs: 30_000 }
      )
    : window.api.gh.prFileContents({
        repoPath: args.repoPath,
        repoId: args.repoId,
        sourceContext: args.sourceContext,
        prNumber: args.prNumber,
        prRepo: args.prRepo ?? null,
        path: args.file.path,
        oldPath: args.file.oldPath,
        status: args.file.status,
        headSha: args.headSha,
        baseSha: args.baseSha,
        ...(args.wakeWslDistro ? { wakeWslDistro: true } : {})
      })
}

/** Least recently used entries go first. Each surface makes its own cache, so neither can evict the other's entries. */
export function createPRFileContentCache(): {
  load: (args: PRFileContentRequestArgs) => Promise<GitHubPRFileContents>
  /** Drops `request` if it is still the cached one, so the next load asks again. */
  evictRequest: (args: PRFileContentRequestArgs, request: Promise<GitHubPRFileContents>) => void
} {
  const entries = new Map<string, PRFileContentCacheEntry>()
  let retainedBytes = 0

  function remove(key: string): void {
    retainedBytes -= entries.get(key)?.byteCount ?? 0
    entries.delete(key)
  }

  function setEntry(
    key: string,
    value: Promise<GitHubPRFileContents> | GitHubPRFileContents,
    byteCount: number | null
  ): void {
    // Reinserting marks the entry newest: Map order is the eviction order.
    remove(key)
    if (byteCount === null) {
      return
    }
    entries.set(key, { value, byteCount })
    retainedBytes += byteCount
    while (
      entries.size > PR_FILE_CONTENT_CACHE_MAX ||
      retainedBytes > PR_FILE_CONTENT_CACHE_MAX_BYTES
    ) {
      const oldest = entries.keys().next().value
      if (oldest === undefined) {
        break
      }
      remove(oldest)
    }
  }

  function promote(key: string, entry: PRFileContentCacheEntry): void {
    // Reinserting marks the entry newest without rescanning its stored byte count.
    entries.delete(key)
    entries.set(key, entry)
  }

  function evictRequest(
    args: PRFileContentRequestArgs,
    request: Promise<GitHubPRFileContents>
  ): void {
    const cacheKey = getPRFileContentCacheKey(args)
    if (entries.get(cacheKey)?.value === request) {
      remove(cacheKey)
    }
  }

  function load(args: PRFileContentRequestArgs): Promise<GitHubPRFileContents> {
    const cacheKey = getPRFileContentCacheKey(args)
    const cached = entries.get(cacheKey)
    // A wake read never joins a passive read in flight, which a stopped distro would refuse.
    if (cached && !(args.wakeWslDistro && cached.value instanceof Promise)) {
      promote(cacheKey, cached)
      return Promise.resolve(cached.value)
    }
    const request = requestPRFileContents(args)
      .then((contents) => {
        if (entries.get(cacheKey)?.value === request) {
          setEntry(cacheKey, contents, getRetainedPRFileContentsByteCount(contents))
        }
        return contents
      })
      .catch((err) => {
        evictRequest(args, request)
        throw err
      })
    setEntry(cacheKey, request, 0)
    return request
  }

  return { load, evictRequest }
}
