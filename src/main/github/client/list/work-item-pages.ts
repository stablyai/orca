import type { ClassifiedError } from '../../../../shared/errors/classified-error'
import { classifyGitHubUnavailable } from '../../../../shared/github/api/api-availability'
import { parseTaskQuery, type ParsedTaskQuery } from '../../../../shared/work-items/task-query'
import {
  limitWorkItems,
  sortWorkItemsByNumber
} from '../../../../shared/work-items/work-item-order'
import { classifyListIssuesError, classifyListPrsError } from '../../api/gh-error-classification'
import {
  ghRepoExecOptions,
  githubRepoContext,
  type LocalGitExecOptions
} from '../../repositories/github-repository-identity'
import type { GitHubRepositoryIdentity as OwnerRepo } from '../../../../shared/github/repositories/repository-identity'
import { errorMessage } from '../../../../shared/errors/error-message'
import { githubHostExecOptions } from '../../repositories/github-repository-host'
import { githubPRStackExecutionScope } from './../github-exec-scope'
import { hydrateWorkItemRepositoryMergeMetadata } from './../detect/hydrate-work-item-merge-metadata'
import type { MainWorkItem } from './../map/work-item-field-coercion'
import {
  assertSshRepoHasResolvedGitHubSource,
  type PartialWorkItemsResult,
  type WorkItemRestGate
} from './work-item-list-request'
import { withNamedWorkItem } from './named-work-item'
import { canGroupSearchText, type WorkItemListSort } from './work-item-search-query'
import { listIssueWorkItemPage } from './work-item-issue-page'
import { listPullRequestWorkItemPage } from './work-item-pr-page'

function sortWorkItems(items: MainWorkItem[], sort?: WorkItemListSort): MainWorkItem[] {
  if (sort !== 'updated') {
    return sortWorkItemsByNumber(items)
  }
  return [...items].sort((a, b) => {
    const aTime = Date.parse(a.updatedAt ?? '')
    const bTime = Date.parse(b.updatedAt ?? '')
    const aValid = Number.isFinite(aTime)
    const bValid = Number.isFinite(bTime)
    if (aValid && bValid && bTime !== aTime) {
      return bTime - aTime
    }
    if (aValid !== bValid) {
      return bValid ? 1 : -1
    }
    return b.number - a.number
  })
}

type WorkItemPageRequest = {
  repoPath: string
  issueOwnerRepo: OwnerRepo | null
  prOwnerRepo: OwnerRepo | null
  limit: number
  page: number
  connectionId?: string | null
  noCache?: boolean
  localGitOptions?: LocalGitExecOptions
  runRest?: WorkItemRestGate
  sort?: WorkItemListSort
}

export async function listRecentWorkItems({
  repoPath,
  issueOwnerRepo,
  prOwnerRepo,
  limit,
  page,
  connectionId,
  noCache,
  localGitOptions = {},
  runRest,
  sort
}: WorkItemPageRequest): Promise<PartialWorkItemsResult> {
  const ghOptions = ghRepoExecOptions(githubRepoContext(repoPath, connectionId, localGitOptions))
  assertSshRepoHasResolvedGitHubSource({ connectionId, issueOwnerRepo, prOwnerRepo })
  const recentQuery = parseTaskQuery('is:open')
  // Isolate missing sources to avoid global searches, and retain successful halves on partial failure.
  const [issuesSettled, prsSettled] = await Promise.allSettled([
    issueOwnerRepo
      ? listIssueWorkItemPage({
          repoPath,
          ownerRepo: issueOwnerRepo,
          query: recentQuery,
          limit,
          page,
          options: { ...ghOptions, ...githubHostExecOptions(issueOwnerRepo) },
          connectionId,
          localGitOptions,
          noCache,
          runRest,
          sort
        })
      : Promise.resolve([]),
    prOwnerRepo
      ? listPullRequestWorkItemPage({
          ownerRepo: prOwnerRepo,
          query: recentQuery,
          limit,
          page,
          options: { ...ghOptions, ...githubHostExecOptions(prOwnerRepo) },
          noCache,
          runRest,
          sort
        })
      : Promise.resolve([])
  ])

  let issues: MainWorkItem[] = []
  let issuesError: ClassifiedError | undefined
  if (issuesSettled.status === 'fulfilled') {
    issues = issuesSettled.value
  } else {
    const stderr =
      issuesSettled.reason instanceof Error
        ? issuesSettled.reason.message
        : String(issuesSettled.reason)
    issuesError = classifyListIssuesError(stderr)
  }

  let prs: MainWorkItem[] = []
  let prsError: ClassifiedError | undefined
  if (prsSettled.status === 'fulfilled') {
    prs = prsSettled.value
    prs = await hydrateWorkItemRepositoryMergeMetadata(
      prs,
      prOwnerRepo,
      { ...ghOptions, ...githubHostExecOptions(prOwnerRepo) },
      githubPRStackExecutionScope(connectionId, localGitOptions)
    )
  } else {
    // Log the issue error before propagating the PR failure to the cross-repo aggregator.
    if (issuesError) {
      console.warn(
        'listRecentWorkItems: both issue and PR sides failed; issuesError was classified:',
        issuesError.type,
        issuesError.message
      )
    }
    // Without issue rows, a partial result would look like an empty success.
    if (issues.length === 0) {
      throw prsSettled.reason
    }
    prsError = classifyListPrsError(errorMessage(prsSettled.reason))
  }

  return {
    items: sortWorkItems([...issues, ...prs], sort).slice(0, limit),
    issuesError,
    prsError
  }
}

export async function listQueriedWorkItems({
  repoPath,
  issueOwnerRepo,
  prOwnerRepo,
  query,
  limit,
  page,
  connectionId,
  noCache,
  skipExhausted,
  localGitOptions = {},
  runRest,
  sort
}: WorkItemPageRequest & {
  query: ParsedTaskQuery
  skipExhausted?: boolean
}): Promise<PartialWorkItemsResult> {
  const ghOptions = ghRepoExecOptions(githubRepoContext(repoPath, connectionId, localGitOptions))
  assertSshRepoHasResolvedGitHubSource({ connectionId, issueOwnerRepo, prOwnerRepo })
  const hasPrOnlyFilter =
    query.state === 'merged' ||
    query.draft ||
    query.reviewRequested !== null ||
    query.reviewedBy !== null
  const issueScope = query.scope !== 'pr' && !hasPrOnlyFilter
  const prScope = query.scope !== 'issue'
  let successfulRequestCount = 0
  let nonAvailabilityFailureCount = 0
  let availabilityError: unknown
  let prsError: ClassifiedError | undefined

  // Preserve classified issue-side failure alongside partial PR results.
  const issueFetch = (async (): Promise<PartialWorkItemsResult> => {
    if (!issueScope) {
      return { items: [] }
    }
    if (!issueOwnerRepo) {
      return { items: [] }
    }
    try {
      const request = {
        repoPath,
        ownerRepo: issueOwnerRepo,
        query,
        limit,
        page,
        options: { ...ghOptions, ...githubHostExecOptions(issueOwnerRepo) },
        connectionId,
        localGitOptions,
        noCache,
        skipExhausted: query.scope === 'issue' && skipExhausted,
        runRest,
        sort
      }
      const items = await withNamedWorkItem('issue', request, listIssueWorkItemPage(request))
      successfulRequestCount += 1
      return { items }
    } catch (err) {
      const stderr = errorMessage(err)
      if (classifyGitHubUnavailable(stderr)) {
        availabilityError = err
      } else {
        nonAvailabilityFailureCount += 1
      }
      return { items: [], issuesError: classifyListIssuesError(stderr) }
    }
  })()

  const prFetch = (async (): Promise<MainWorkItem[]> => {
    if (!prScope) {
      return []
    }
    if (!prOwnerRepo) {
      return []
    }
    try {
      const request = {
        repoPath,
        ownerRepo: prOwnerRepo,
        limit,
        query,
        page,
        options: { ...ghOptions, ...githubHostExecOptions(prOwnerRepo) },
        connectionId,
        localGitOptions,
        noCache,
        skipExhausted: skipExhausted && query.scope === 'pr' && canGroupSearchText(query.freeText),
        runRest,
        sort
      }
      const mapped = await withNamedWorkItem('pr', request, listPullRequestWorkItemPage(request))
      const hydrated = await hydrateWorkItemRepositoryMergeMetadata(
        mapped,
        prOwnerRepo,
        { ...ghOptions, ...githubHostExecOptions(prOwnerRepo) },
        githubPRStackExecutionScope(connectionId, localGitOptions)
      )
      successfulRequestCount += 1
      if (query.state === 'closed') {
        return hydrated.filter((item) => item.state !== 'merged')
      }
      return hydrated
    } catch (err) {
      console.warn('listQueriedWorkItems PRs partial failure:', err)
      const stderr = errorMessage(err)
      prsError = classifyListPrsError(stderr)
      if (classifyGitHubUnavailable(stderr)) {
        availabilityError ??= err
      } else {
        nonAvailabilityFailureCount += 1
      }
      return []
    }
  })()

  const [issueResult, prItems] = await Promise.all([issueFetch, prFetch])
  if (availabilityError && successfulRequestCount === 0 && nonAvailabilityFailureCount === 0) {
    // Shared availability failure across both halves means an outage, not an empty result.
    throw availabilityError
  }
  return {
    items: limitWorkItems(sortWorkItems([...issueResult.items, ...prItems], sort), limit),
    issuesError: issueResult.issuesError,
    prsError
  }
}
