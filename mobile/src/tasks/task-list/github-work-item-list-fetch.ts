import { translate } from '../../i18n/mobile-i18n'
import type { ClassifiedError } from '#shared/errors/classified-error'
import { getWorkItemPageErrorTypes } from '#shared/github/work-items/work-item-page-errors'
import {
  CROSS_REPO_DISPLAY_LIMIT,
  PER_REPO_FETCH_LIMIT,
  getTaskPagePerRepoLimit,
  taskPageToGitHubApiPage
} from '#shared/work-items/work-item-pagination'
import { isGitHubWorkItemsSshRemoteRequiredError } from '#shared/github/work-items/work-item-ssh-error'
import { sortWorkItemsByRecency } from '#shared/work-items/work-item-order'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { isMobileMethodUnavailableError } from '../../transport/rpc/mobile-method-unavailable'
import {
  type GitHubIssueSourceError,
  type GitHubIssueSourceFallback,
  extractGitHubIssueSourceError,
  extractGitHubIssueSourceFallback
} from '../hosted-review/github-work-item-source-errors'
import { createGitHubTask, mapWithConcurrency } from '../item-detail/mobile-tasks-item-mapping'
import type { TaskItem } from '../mobile-tasks-project-workspace-types'
import type { UnreadRepo } from '../screen-state/task-queries'
import type {
  GitHubRepoSources,
  GitHubWorkItem,
  RepoSummary
} from '../mobile-tasks-provider-detail-types'
import {
  githubWorkItemSearchBatchRead,
  githubWorkItemSearchRead
} from '../providers/mobile-task-source-search-operations'
import {
  gitHubListCacheParams,
  isGitHubBatchUnsupported,
  markGitHubBatchUnsupported,
  repoBatchHostKey,
  withGitHubClientSlot
} from './github-work-item-client-slots'
import { streamFailure } from './task-stream-failures'
import { GITHUB_REPO_CONCURRENCY } from './mobile-tasks-options'

export type TasksWslWake = boolean | { readonly repoPath: string }

export function shouldWakeWslForRepo(wake: TasksWslWake | undefined, repoPath: string): boolean {
  return wake === true || (typeof wake === 'object' && wake.repoPath === repoPath)
}

type GitHubTaskItem = Extract<TaskItem, { provider: 'github' }>
type GitHubRawWorkItem = Omit<GitHubWorkItem, 'repoId' | 'repoName'>

type GitHubRepoQueryOutcome = {
  items: GitHubTaskItem[]
  repoId: string
  sources?: GitHubRepoSources
  errorTypes?: ClassifiedError['type'][]
  incomplete?: boolean
  unread?: UnreadRepo[]
  sourceError?: GitHubIssueSourceError | null
  sourceFallback?: GitHubIssueSourceFallback | null
  error?: string
}

export type GitHubItemsPageResult = {
  items: GitHubTaskItem[]
  failedRepoIds: string[]
  // Repos whose rows for this page may still load on a retry.
  incompleteRepoIds: string[]
  unread: UnreadRepo[]
  firstError?: string
  errorTypes: ClassifiedError['type'][]
  sourcesByRepoId: Record<string, GitHubRepoSources>
  sourceErrors: GitHubIssueSourceError[]
  sourceFallbacks: GitHubIssueSourceFallback[]
}

// Past GitHub's search window there are no more rows to read.
const hidesRows = (errors: unknown): boolean =>
  getWorkItemPageErrorTypes(errors).some((type) => type !== 'validation_error')

function unreadParts(repoId: string, errors: unknown): UnreadRepo[] {
  if (typeof errors !== 'object' || errors === null) {
    return hidesRows(errors) ? [{ repoId }] : []
  }
  const parts: UnreadRepo[] = []
  if ('issues' in errors && hidesRows({ issues: errors.issues })) {
    parts.push({ repoId, type: 'issue' })
  }
  if ('prs' in errors && hidesRows({ prs: errors.prs })) {
    parts.push({ repoId, type: 'pr' })
  }
  return parts
}

function decodeRepoQueryOutcome(
  repo: RepoSummary,
  envelope: {
    items: GitHubRawWorkItem[]
    sources?: GitHubRepoSources
    errors?: { issues?: { message: string } }
    issueSourceFellBack?: true
  },
  rawErrors: unknown
): GitHubRepoQueryOutcome {
  return {
    items: envelope.items.map((item) => createGitHubTask(repo, item)),
    sources: envelope.sources,
    errorTypes: getWorkItemPageErrorTypes(rawErrors),
    incomplete: hidesRows(rawErrors),
    unread: unreadParts(repo.id, rawErrors),
    sourceError: extractGitHubIssueSourceError(repo, envelope),
    sourceFallback: extractGitHubIssueSourceFallback(repo, envelope),
    repoId: repo.id
  }
}

function repoFetchFailureOutcome(repo: RepoSummary, err: unknown): GitHubRepoQueryOutcome {
  const isExpectedSshSkip = isGitHubWorkItemsSshRemoteRequiredError(err)
  const logWorkItemFetchFailure = isExpectedSshSkip ? console.log : console.warn
  logWorkItemFetchFailure(
    '[mobile tasks] failed to fetch github work items',
    repo.id,
    isExpectedSshSkip && err instanceof Error ? err.message : err
  )
  return {
    items: [],
    repoId: repo.id,
    incomplete: !isExpectedSshSkip,
    unread: [{ repoId: repo.id }],
    error:
      err instanceof Error
        ? streamFailure('github', err)
        : translate('tasks.listErrors.loadGitHubTasksFailed', 'Failed to load GitHub tasks')
  }
}

function aggregateGitHubOutcomes(results: GitHubRepoQueryOutcome[]): GitHubItemsPageResult {
  const sourcesByRepoId: Record<string, GitHubRepoSources> = {}
  const sourceErrors: GitHubIssueSourceError[] = []
  const sourceFallbacks: GitHubIssueSourceFallback[] = []
  for (const result of results) {
    if (result.sources) {
      sourcesByRepoId[result.repoId] = result.sources
    }
    if (result.sourceError) {
      sourceErrors.push(result.sourceError)
    }
    if (result.sourceFallback) {
      sourceFallbacks.push(result.sourceFallback)
    }
  }
  return {
    items: sortWorkItemsByRecency(
      results.flatMap((result) => result.items),
      (item) => item.source
    ),
    failedRepoIds: results.filter((result) => result.error).map((result) => result.repoId),
    incompleteRepoIds: results.filter((result) => result.incomplete).map((result) => result.repoId),
    unread: results.flatMap((result) => result.unread ?? []),
    firstError: results.find((result) => result.error)?.error,
    errorTypes: results.flatMap((result) => result.errorTypes ?? []),
    sourcesByRepoId,
    sourceErrors,
    sourceFallbacks
  }
}

async function fetchSingleRepoQuery(
  requestClient: RpcClient,
  repo: RepoSummary,
  query: string,
  perRepoLimit: number,
  apiPage: number,
  wakeWslDistro?: TasksWslWake
): Promise<GitHubRepoQueryOutcome> {
  try {
    const reply = await githubWorkItemSearchRead.request(requestClient, {
      repo: `id:${repo.id}`,
      limit: perRepoLimit,
      query,
      page: apiPage,
      ...gitHubListCacheParams(requestClient),
      // Only a Tasks Refresh or Retry may start the host's stopped WSL distro.
      ...(shouldWakeWslForRepo(wakeWslDistro, repo.path) ? { wakeWslDistro: true } : {})
    })
    const decoded = githubWorkItemSearchRead.interpret(reply)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the schema requires `items` and each row's `labels`, and types the other eight (`id`, `type`, `number`, `title`, `state`, `url`, `updatedAt`, `author`). Two gaps keep the cast: the salvaged members type as `T | undefined` where GitHubWorkItem declares them required, and `sources`/`errors`/`issueSourceFellBack` are deliberately `z.unknown()` because the two banner extractors below read them member by member with their own guards.
    const envelope = decoded as {
      items: GitHubRawWorkItem[]
      sources?: GitHubRepoSources
      errors?: { issues?: { message: string } }
      issueSourceFellBack?: true
    }
    return decodeRepoQueryOutcome(repo, envelope, decoded.errors)
  } catch (err) {
    return repoFetchFailureOutcome(repo, err)
  }
}

export async function fetchGitHubItemsPageRequest(
  requestClient: RpcClient,
  queriedRepos: RepoSummary[],
  query: string,
  taskPage = 0,
  isCurrent: () => boolean = () => true,
  options?: { wakeWslDistro?: TasksWslWake; perRepoLimit?: number }
): Promise<GitHubItemsPageResult> {
  const perRepoLimit =
    options?.perRepoLimit ??
    getTaskPagePerRepoLimit(queriedRepos.length, PER_REPO_FETCH_LIMIT, CROSS_REPO_DISPLAY_LIMIT)
  const apiPage = taskPageToGitHubApiPage(taskPage)
  const results = await mapWithConcurrency(queriedRepos, GITHUB_REPO_CONCURRENCY, (repo) =>
    withGitHubClientSlot(requestClient, () =>
      isCurrent()
        ? fetchSingleRepoQuery(
            requestClient,
            repo,
            query,
            perRepoLimit,
            apiPage,
            options?.wakeWslDistro
          )
        : Promise.resolve({ items: [], repoId: repo.id })
    )
  )
  return aggregateGitHubOutcomes(results)
}

export async function fetchGitHubItemsBatchRequest(
  requestClient: RpcClient,
  queriedRepos: RepoSummary[],
  queries: readonly string[],
  taskPage = 0,
  isCurrent: () => boolean = () => true,
  options?: { wakeWslDistro?: TasksWslWake; perRepoLimit?: number }
): Promise<GitHubItemsPageResult[]> {
  if (queries.length === 0) {
    return []
  }
  const perRepoLimit =
    options?.perRepoLimit ??
    getTaskPagePerRepoLimit(queriedRepos.length, PER_REPO_FETCH_LIMIT, CROSS_REPO_DISPLAY_LIMIT)
  const apiPage = taskPageToGitHubApiPage(taskPage)
  const runLegacyQueries = async (repo: RepoSummary): Promise<GitHubRepoQueryOutcome[]> => {
    const outcomes: GitHubRepoQueryOutcome[] = []
    for (const query of queries) {
      outcomes.push(
        isCurrent()
          ? await fetchSingleRepoQuery(
              requestClient,
              repo,
              query,
              perRepoLimit,
              apiPage,
              options?.wakeWslDistro
            )
          : { items: [], repoId: repo.id }
      )
    }
    return outcomes
  }

  const perRepoOutcomes = await mapWithConcurrency(queriedRepos, GITHUB_REPO_CONCURRENCY, (repo) =>
    withGitHubClientSlot(requestClient, async () => {
      if (!isCurrent()) {
        return queries.map(() => ({ items: [], repoId: repo.id }))
      }
      const hostKey = repoBatchHostKey(repo)
      if (isGitHubBatchUnsupported(requestClient, hostKey)) {
        return runLegacyQueries(repo)
      }
      try {
        const reply = await githubWorkItemSearchBatchRead.request(requestClient, {
          repo: `id:${repo.id}`,
          limit: perRepoLimit,
          queries: [...queries],
          page: apiPage,
          ...gitHubListCacheParams(requestClient),
          // Only a Tasks Refresh or Retry may start the host's stopped WSL distro.
          ...(shouldWakeWslForRepo(options?.wakeWslDistro, repo.path)
            ? { wakeWslDistro: true }
            : {})
        })
        if (!reply.ok && isMobileMethodUnavailableError(reply.error.code, reply.error.message)) {
          markGitHubBatchUnsupported(requestClient, hostKey)
          return await runLegacyQueries(repo)
        }
        const decoded = githubWorkItemSearchBatchRead.interpret(reply)
        if (decoded.results.length !== queries.length) {
          throw new Error('Incompatible GitHub work item batch response')
        }
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each batch entry uses the same salvaged row schema as single-query listWorkItems; `sources` and `issueSourceFellBack` are read through guarded banner extractors.
        const batch = decoded as {
          results: {
            items: GitHubRawWorkItem[]
            errors?: { issues?: { message: string } }
            error?: string
          }[]
          sources?: GitHubRepoSources
          issueSourceFellBack?: true
        }
        return batch.results.map((entry, index) =>
          entry.error !== undefined
            ? repoFetchFailureOutcome(repo, new Error(entry.error || 'Failed to load GitHub tasks'))
            : decodeRepoQueryOutcome(
                repo,
                {
                  ...entry,
                  sources: batch.sources,
                  issueSourceFellBack: batch.issueSourceFellBack
                },
                decoded.results[index]?.errors
              )
        )
      } catch (err) {
        const failure = repoFetchFailureOutcome(repo, err)
        return queries.map(() => failure)
      }
    })
  )

  return queries.map((_, queryIndex) =>
    aggregateGitHubOutcomes(perRepoOutcomes.map((repoResult) => repoResult[queryIndex]!))
  )
}
