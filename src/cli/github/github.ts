import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import type {
  GitHubTaskCacheState,
  PrefetchGitHubTasksResult
} from '#shared/github/work-items/github-task-cache-types'
import type { RuntimeRpcSuccess } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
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
const PREFETCH_TIMEOUT_MS = 120_000

type ParsedGitHubPrefetchArgs = {
  repos?: string[]
  all?: boolean
  state: GitHubTaskCacheState
  limit?: number
}

type GitHubPrefetchClient = {
  call: (
    method: 'github.prefetchTasks',
    params: ParsedGitHubPrefetchArgs & { forceRefresh: boolean },
    options?: { timeoutMs?: number }
  ) => Promise<RuntimeRpcSuccess<PrefetchGitHubTasksResult>>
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

export async function runGitHubPrefetch(context: {
  flags: Map<string, string | boolean>
  client: GitHubPrefetchClient
  json: boolean
}): Promise<void> {
  const parsed = parseGitHubPrefetchArgs(context.flags)
  const response = await context.client
    .call(
      'github.prefetchTasks',
      { ...parsed, forceRefresh: true },
      { timeoutMs: PREFETCH_TIMEOUT_MS }
    )
    .catch((error: unknown) => {
      if (isMethodMissing(error, HOSTS_BEFORE.v1_4_329)) {
        throw new RuntimeClientError(
          'incompatible_runtime',
          'This Orca host does not support prefetching GitHub tasks yet. Update Orca and try again.'
        )
      }
      throw error
    })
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
