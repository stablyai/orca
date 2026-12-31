import { errorMessage } from '#shared/errors/error-message'
import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import type {
  GitHubTaskCacheState,
  PrefetchGitHubTasksRepoResult,
  PrefetchGitHubTasksResult
} from '#shared/github/work-items/github-task-cache-types'
import type { RuntimeRpcSuccess } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import {
  getOptionalPositiveIntegerFlag,
  getOptionalStringFlag,
  getPresentNonBlankRepeatedStringFlag
} from '../arguments/flags'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { formatGitHubPrefetchResult } from './github-format'

const MAX_PREFETCH_LIMIT = 500
const PREFETCH_CHUNK_SIZE = 5
const PREFETCH_CHUNK_TIMEOUT_MS = 60_000
const REPO_LIST_TIMEOUT_MS = 30_000

type ParsedGitHubPrefetchArgs = {
  repos?: string[]
  all?: boolean
  state: GitHubTaskCacheState
  limit?: number
}

type PrefetchTargetMeta = {
  selector: string
  repoId?: string
  repoName?: string
  repoPath?: string
}

type GitHubPrefetchClient = {
  call: {
    (
      method: 'repo.list',
      params?: Record<string, never>,
      options?: { timeoutMs?: number }
    ): Promise<RuntimeRpcSuccess<RpcResultByMethod['repo.list']>>
    (
      method: 'github.prefetchTasks',
      params: ParsedGitHubPrefetchArgs & { forceRefresh: boolean },
      options?: { timeoutMs?: number }
    ): Promise<RuntimeRpcSuccess<PrefetchGitHubTasksResult>>
  }
}

function parsePrefetchState(flags: Map<string, string | boolean>): GitHubTaskCacheState {
  const raw = getOptionalStringFlag(flags, 'state')?.trim().toLowerCase()
  if (raw === undefined || raw === 'open' || raw === 'closed' || raw === 'all') {
    return raw ?? 'open'
  }
  throw new RuntimeClientError('invalid_argument', '--state must be open, closed, or all.')
}

export function parseGitHubPrefetchArgs(
  flags: Map<string, string | boolean>
): ParsedGitHubPrefetchArgs {
  const repos = getPresentNonBlankRepeatedStringFlag(flags, 'repo')
  const all = flags.get('all') === true
  if (all && repos.length > 0) {
    throw new RuntimeClientError('invalid_argument', 'Use either --repo or --all, not both.')
  }
  if (!all && repos.length === 0) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Pass --repo <owner/repo|selector> or --all to choose repositories to prefetch.'
    )
  }
  const state = parsePrefetchState(flags)
  const limit = getOptionalPositiveIntegerFlag(flags, 'limit')
  if (limit !== undefined && limit > MAX_PREFETCH_LIMIT) {
    throw new RuntimeClientError(
      'invalid_argument',
      `--limit must be between 1 and ${MAX_PREFETCH_LIMIT}.`
    )
  }
  return {
    ...(all ? { all: true } : { repos }),
    state,
    ...(limit !== undefined ? { limit } : {})
  }
}

function mapIncompatibleError(error: unknown): never {
  if (isMethodMissing(error, HOSTS_BEFORE.v1_4_329)) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'This Orca host does not support prefetching GitHub tasks yet. Update Orca and try again.'
    )
  }
  throw error
}

function chunkTargets(targets: readonly PrefetchTargetMeta[]): PrefetchTargetMeta[][] {
  const chunks: PrefetchTargetMeta[][] = []
  for (let i = 0; i < targets.length; i += PREFETCH_CHUNK_SIZE) {
    chunks.push(targets.slice(i, i + PREFETCH_CHUNK_SIZE))
  }
  return chunks
}

function buildFailedChunkEntries(
  chunk: readonly PrefetchTargetMeta[],
  state: GitHubTaskCacheState,
  errorText: string
): PrefetchGitHubTasksRepoResult[] {
  return chunk.map((target) => ({
    ...(target.repoId ? { repoId: target.repoId } : {}),
    repoName: target.repoName ?? target.selector,
    ...(target.repoPath ? { repoPath: target.repoPath } : {}),
    ownerRepo: null,
    state,
    status: 'failed',
    issueCount: 0,
    error: errorText
  }))
}

function summarizeMergedRepos(
  state: GitHubTaskCacheState,
  repos: PrefetchGitHubTasksRepoResult[]
): PrefetchGitHubTasksResult {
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
  return { state, prefetchedRepos, skippedRepos, failedRepos, totalIssues, repos }
}

async function discoverAllRepoTargets(client: GitHubPrefetchClient): Promise<{
  targets: PrefetchTargetMeta[]
  meta: RuntimeRpcSuccess<PrefetchGitHubTasksResult>['_meta']
} | null> {
  const listed = await client.call('repo.list', {}, { timeoutMs: REPO_LIST_TIMEOUT_MS })
  if (!('repos' in listed.result) || !Array.isArray(listed.result.repos)) {
    return null
  }
  const targets: PrefetchTargetMeta[] = []
  for (const row of listed.result.repos) {
    if (typeof row?.id !== 'string' || row.id.length === 0) {
      return null
    }
    targets.push({
      selector: `id:${row.id}`,
      repoId: row.id,
      ...(typeof row.displayName === 'string' ? { repoName: row.displayName } : {}),
      ...(typeof row.path === 'string' ? { repoPath: row.path } : {})
    })
  }
  return { targets, meta: listed._meta }
}

async function executeChunkedPrefetch(
  client: GitHubPrefetchClient,
  parsed: ParsedGitHubPrefetchArgs,
  targets: readonly PrefetchTargetMeta[],
  fallbackMeta?: RuntimeRpcSuccess<PrefetchGitHubTasksResult>['_meta']
): Promise<RuntimeRpcSuccess<PrefetchGitHubTasksResult>> {
  const chunks = chunkTargets(targets)
  const mergedRepos: PrefetchGitHubTasksRepoResult[] = []
  let lastMeta: RuntimeRpcSuccess<PrefetchGitHubTasksResult>['_meta'] = fallbackMeta ?? {
    runtimeId: 'unknown'
  }
  let lastId = 'prefetch'
  let completedChunks = 0

  for (let i = 0; i < chunks.length; i += 1) {
    const chunk = chunks[i]
    try {
      const response = await client.call(
        'github.prefetchTasks',
        {
          repos: chunk.map((target) => target.selector),
          state: parsed.state,
          ...(parsed.limit !== undefined ? { limit: parsed.limit } : {}),
          forceRefresh: true
        },
        { timeoutMs: PREFETCH_CHUNK_TIMEOUT_MS }
      )
      completedChunks += 1
      lastId = response.id
      lastMeta = response._meta
      mergedRepos.push(...response.result.repos)
    } catch (error) {
      if (isMethodMissing(error, HOSTS_BEFORE.v1_4_329)) {
        mapIncompatibleError(error)
      }
      const isTimeout = error instanceof RuntimeClientError && error.code === 'runtime_timeout'
      if (isTimeout) {
        mergedRepos.push(...buildFailedChunkEntries(chunk, parsed.state, errorMessage(error)))
        continue
      }
      if (completedChunks > 0) {
        const remaining = chunks.slice(i).flat()
        mergedRepos.push(...buildFailedChunkEntries(remaining, parsed.state, errorMessage(error)))
        break
      }
      throw error
    }
  }

  return {
    ok: true,
    id: lastId,
    _meta: lastMeta,
    result: summarizeMergedRepos(parsed.state, mergedRepos)
  }
}

export async function runGitHubPrefetch(context: {
  flags: Map<string, string | boolean>
  client: GitHubPrefetchClient
  json: boolean
}): Promise<void> {
  const parsed = parseGitHubPrefetchArgs(context.flags)
  let targets: PrefetchTargetMeta[] | null = null
  let fallbackMeta: RuntimeRpcSuccess<PrefetchGitHubTasksResult>['_meta'] | undefined
  if (parsed.all) {
    const discovered = await discoverAllRepoTargets(context.client)
    if (discovered && discovered.targets.length > 0) {
      targets = discovered.targets
      fallbackMeta = discovered.meta
    }
  } else if (parsed.repos && parsed.repos.length > 0) {
    targets = parsed.repos.map((selector) => ({ selector }))
  }

  const response = targets
    ? await executeChunkedPrefetch(context.client, parsed, targets, fallbackMeta)
    : await context.client
        .call(
          'github.prefetchTasks',
          { ...parsed, forceRefresh: true },
          { timeoutMs: PREFETCH_CHUNK_TIMEOUT_MS }
        )
        .catch(mapIncompatibleError)

  printResult(response, context.json, formatGitHubPrefetchResult)
  if (response.result.failedRepos > 0) {
    process.exitCode = 1
  }
}

export const GITHUB_HANDLERS: Record<string, CommandHandler> = {
  'github prefetch': async (context) => {
    await runGitHubPrefetch(context)
  }
}
