import { useCallback, useEffect, useMemo, useState } from 'react'
import { githubTaskBinding } from '@/lib/work-items/github/github-task-observation'
import { getTaskPageRepoSourceContext } from '@/lib/work-items/task-repo-source-context'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { ipcOrRuntimeTargetForHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { getWslDistroFromPath } from '@/runtime/hosts/preflight/local-preflight-context'
import { appStoreActions } from '@/store/actions'
import { workItemsCacheKey } from '@/store/github/cache/cache-identity'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { PreflightStatus } from '../../../../preload/api/preflight/preflight-api'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { GitHubWorkItem } from '../../../../shared/github/work-items/work-item-types'
import { isGitHubWorkItemsSshRemoteRequiredError } from '../../../../shared/github/work-items/work-item-ssh-error'
import type { Repo } from '../../../../shared/repository/repo-types'
import { getTaskSourceCacheScope } from '../../../../shared/work-items/task-source-context'
import {
  listOwnPullRequests,
  needsOwnPullRequests,
  type QuiboOwnPullRequestList
} from './quibo-own-pull-requests-client'

export type QuiboPullRequestFilter = 'all' | 'open' | 'review' | 'merged'
export type QuiboPullRequestProblem =
  | 'gh-missing'
  | 'signed-out'
  | 'not-github'
  | 'needs-update'
  | 'unread'

// Why: not Orca's Tasks limit, whose cached lists may miss a failed pull request read.
export const PULL_REQUEST_LIMIT = 50

const QUERIES: Record<QuiboPullRequestFilter, string> = {
  all: 'is:pr',
  open: 'is:pr is:open',
  // The same read as Open: a review request is a fact of each row.
  review: 'is:pr is:open',
  merged: 'is:pr is:merged'
}

const OWN_PROBLEMS: Record<QuiboOwnPullRequestList['status'], QuiboPullRequestProblem | null> = {
  ready: null,
  'not-installed': 'gh-missing',
  'signed-out': 'signed-out',
  'not-github': 'not-github',
  'needs-update': 'needs-update',
  unavailable: 'unread'
}

const PREFLIGHT_TIMEOUT_MS = 15_000

/** Why the list failed, asked only after it did, on the computer that holds the repository. */
async function findProblem(repo: Repo, error: unknown): Promise<QuiboPullRequestProblem> {
  if (isGitHubWorkItemsSshRemoteRequiredError(error)) {
    return 'not-github'
  }
  const target = ipcOrRuntimeTargetForHostId(getRepoExecutionHostId(repo))
  if (!target) {
    return 'unread'
  }
  try {
    const wslDistro = getWslDistroFromPath(repo.path)
    const { gh } =
      target.kind === 'environment'
        ? await callRuntimeRpc<PreflightStatus>(
            target,
            'preflight.check',
            { force: true },
            { timeoutMs: PREFLIGHT_TIMEOUT_MS }
          )
        : await window.api.preflight.check({ force: true, ...(wslDistro ? { wslDistro } : {}) })
    if (!gh.installed) {
      return 'gh-missing'
    }
    return gh.authenticated || gh.authTimedOut ? 'unread' : 'signed-out'
  } catch {
    return 'unread'
  }
}

export type QuiboAppPullRequests = {
  /** Null until a read succeeds; the last list stays after a failed one. */
  items: readonly GitHubWorkItem[] | null
  loading: boolean
  problem: QuiboPullRequestProblem | null
  /** The computer does not say who was asked for a review. */
  reviewUnknown: boolean
  /** There may be older ones than the list holds. */
  limited: boolean
  refresh: () => void
}

/** One list of the app's own pull requests, kept until the person asks again. */
export function useQuiboAppPullRequests(
  repo: Repo,
  filter: QuiboPullRequestFilter
): QuiboAppPullRequests {
  const query = QUERIES[filter]
  const sourceContext = useMemo(() => getTaskPageRepoSourceContext(repo, 'github'), [repo])
  const key = workItemsCacheKey(
    repo.id,
    PULL_REQUEST_LIMIT,
    query,
    sourceContext ? getTaskSourceCacheScope(sourceContext) : null,
    githubTaskBinding(repo)
  )
  const entry = useAppStoreKey(
    'workItemsCache',
    useCallback((cache) => cache[key], [key])
  )
  const own = needsOwnPullRequests(repo)
  const [ownItems, setOwnItems] = useState<
    Readonly<Record<string, readonly GitHubWorkItem[] | undefined>>
  >({})
  const [reads, setReads] = useState<
    Readonly<Record<string, { loading: boolean; problem: QuiboPullRequestProblem | null }>>
  >({})

  const read = useCallback(
    async (force: boolean): Promise<void> => {
      const settle = (loading: boolean, problem: QuiboPullRequestProblem | null): void =>
        setReads((last) => ({ ...last, [key]: { loading, problem } }))
      settle(true, null)
      if (own) {
        const answer = await listOwnPullRequests(repo, {
          query,
          limit: PULL_REQUEST_LIMIT,
          noCache: force
        })
        if (answer.status === 'ready') {
          setOwnItems((last) => ({ ...last, [key]: answer.items }))
        }
        settle(false, OWN_PROBLEMS[answer.status])
        return
      }
      try {
        const items = await appStoreActions.fetchWorkItems(
          repo.id,
          repo.path,
          PULL_REQUEST_LIMIT,
          query,
          { force, noCache: force, requireComplete: true, wakeWslDistro: true, sourceContext }
        )
        settle(false, items ? null : 'unread')
      } catch (error) {
        settle(false, await findProblem(repo, error))
      }
    },
    [key, own, query, repo, sourceContext]
  )

  const started = reads[key] !== undefined
  useEffect(() => {
    if (!started) {
      void read(false)
    }
  }, [started, read])

  const state = reads[key]
  const loading = state?.loading ?? true
  const rows = (own ? ownItems[key] : entry?.data) ?? null
  return {
    items:
      rows && filter === 'review'
        ? rows.filter((item) => (item.reviewRequests?.length ?? 0) > 0)
        : rows,
    loading,
    problem:
      state?.problem ??
      (!own && rows && entry?.sources && !entry.sources.prs
        ? 'not-github'
        : !rows && !loading
          ? 'unread'
          : null),
    reviewUnknown: filter === 'review' && (rows ?? []).some((item) => !item.reviewRequests),
    limited: (rows?.length ?? 0) >= PULL_REQUEST_LIMIT,
    refresh: () => void read(true)
  }
}
