import type { IssueSourcePreference } from '#shared/repository/repo-types'
import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import { extractExecError } from '../../../git/command-runner/process-capture/exec-error'
import { revalidateGitHubRestJson } from '../../api/github-rest-revalidation'
import { classifyGhError } from '../../api/gh-error-classification'
import {
  ghRepoExecOptions,
  githubRepoContext,
  type LocalGitExecOptions
} from '../../repositories/github-repository-identity'
import { githubHostExecOptions } from '../../repositories/github-repository-host'
import type { GitHubRepositoryIdentity as GitHubApiRepository } from '#shared/github/repositories/repository-identity'
import {
  githubPRStackExecutionScope,
  ownerRepoFromPullRequestUrl,
  type GhExecOptions
} from './../github-exec-scope'
import { resolvePullRequestLookupCandidates } from './../pull-request-lookup-candidates'
import { mergeMethodsForStackLookup } from '#shared/github/pull-requests/merge/pull-request-merge-methods'
import { detectRepositoryMergeMetadata } from './../detect/repository-merge-metadata'
import { getCachedGitHubPRStackSummary } from './../lookup/pr-stack-summary-cache'
import {
  WORK_ITEM_PR_DETAIL_JSON_FIELDS,
  usersFromUnknown,
  latestReviewsFromUnknown,
  type MainWorkItem
} from './../map/work-item-field-coercion'
import { mapIssueWorkItem, mapPullRequestWorkItem } from './../map/work-item'
import { readCompletePRCheckObservation } from '../check/complete-pr-check-observation'
import { summarizePRCheckRollup } from '#shared/source-control/checks/pr-check-status'
import { errorMessage } from '#shared/errors/error-message'

export type PRWorkItemReadOptions = {
  includeChecksSummary?: boolean
  rejectOnFailure?: boolean
  /** For callers that use neither the repository's merge settings nor the PR's stack. */
  omitMergeSettings?: boolean
  /** Fails with gh instead of asking REST too, for a number that may well not be a PR. */
  skipRestFallback?: boolean
}

async function withCompletePRChecks(
  item: MainWorkItem,
  repository: GitHubApiRepository | null,
  number: number,
  options: GhExecOptions,
  { includeChecksSummary = true }: PRWorkItemReadOptions
): Promise<MainWorkItem> {
  const source = repository ?? ownerRepoFromPullRequestUrl(item.url)
  const rollup =
    includeChecksSummary && source && item.number === number
      ? await readCompletePRCheckObservation(source, number, item.headSha, options)
      : undefined
  return {
    ...item,
    checksSummary: rollup === undefined ? undefined : summarizePRCheckRollup(rollup)
  }
}
export async function fetchIssueWorkItem(
  repoPath: string,
  ownerRepo: GitHubApiRepository | null,
  number: number,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {},
  environment?: NodeJS.ProcessEnv
): Promise<MainWorkItem | null> {
  const ghOptions = {
    ...ghRepoExecOptions(githubRepoContext(repoPath, connectionId, localGitOptions)),
    ...githubHostExecOptions(ownerRepo),
    ...(environment ? { env: environment } : {})
  }
  if (ownerRepo) {
    const stdout = await revalidateGitHubRestJson(
      ownerRepo,
      `repos/${ownerRepo.owner}/${ownerRepo.repo}/issues/${number}`,
      ghOptions
    )
    const item = JSON.parse(stdout) as Record<string, unknown>
    if ('pull_request' in item) {
      return null
    }
    return mapIssueWorkItem(item, ownerRepo)
  }

  if (connectionId) {
    // SSH-backed gh has no local cwd; ambient GH_REPO/GH_HOST could identify unrelated work.
    return null
  }

  const fields = 'number,title,state,url,labels,updatedAt,author'
  const readIssue = (selection: string) =>
    ghExecFileAsync(['issue', 'view', String(number), '--json', selection], ghOptions)
  const { stdout } = await readIssue(`${fields},stateReason`).catch((error: unknown) => {
    if (!/unknown json field: "stateReason"/i.test(extractExecError(error).stderr)) {
      throw error
    }
    return readIssue(fields)
  })
  return mapIssueWorkItem(JSON.parse(stdout) as Record<string, unknown>)
}

// REST pull data omits latestReviews; retain gh's reviewer fields.
export const WORK_ITEM_PR_REVIEW_JSON_FIELDS = 'reviewRequests,latestReviews'

export async function fetchPullRequestReviewFields(
  number: number,
  ownerRepo: GitHubApiRepository | null,
  ghOptions: GhExecOptions
): Promise<Pick<MainWorkItem, 'reviewRequests' | 'latestReviews'>> {
  try {
    const args = ownerRepo
      ? [
          'pr',
          'view',
          String(number),
          '--repo',
          `${ownerRepo.owner}/${ownerRepo.repo}`,
          '--json',
          WORK_ITEM_PR_REVIEW_JSON_FIELDS
        ]
      : ['pr', 'view', String(number), '--json', WORK_ITEM_PR_REVIEW_JSON_FIELDS]
    const { stdout } = await ghExecFileAsync(args, ghOptions)
    const item = JSON.parse(stdout) as Record<string, unknown>
    return {
      ...(item.reviewRequests !== undefined
        ? { reviewRequests: usersFromUnknown(item.reviewRequests) }
        : {}),
      ...(item.latestReviews !== undefined
        ? { latestReviews: latestReviewsFromUnknown(item.latestReviews) }
        : {})
    }
  } catch {
    return {}
  }
}

export async function fetchPullRequestWorkItem(
  repoPath: string,
  ownerRepo: GitHubApiRepository | null,
  number: number,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {},
  readOptions: PRWorkItemReadOptions = {}
): Promise<MainWorkItem | null> {
  const ghOptions = {
    ...ghRepoExecOptions(githubRepoContext(repoPath, connectionId, localGitOptions)),
    ...githubHostExecOptions(ownerRepo)
  }
  if (ownerRepo) {
    const executionScope = githubPRStackExecutionScope(connectionId, localGitOptions)
    try {
      const view = ghExecFileAsync(
        [
          'pr',
          'view',
          String(number),
          '--repo',
          `${ownerRepo.owner}/${ownerRepo.repo}`,
          '--json',
          WORK_ITEM_PR_DETAIL_JSON_FIELDS
        ],
        ghOptions
      )
      // With no checks to wait for, the stack is read alongside the PR; the read below joins this one.
      if (readOptions.includeChecksSummary === false && !readOptions.omitMergeSettings) {
        void getCachedGitHubPRStackSummary(ownerRepo, number, ghOptions, executionScope).catch(
          () => undefined
        )
      }
      const { stdout } = await view
      const item = JSON.parse(stdout) as Record<string, unknown>
      const mapped = await withCompletePRChecks(
        mapPullRequestWorkItem(item, ownerRepo),
        ownerRepo,
        number,
        ghOptions,
        readOptions
      )
      const baseRefName = typeof item.baseRefName === 'string' ? item.baseRefName : undefined
      if (readOptions.omitMergeSettings) {
        // Shared by the base branch's PRs, and still wanted once one of them is opened.
        void detectRepositoryMergeMetadata(ownerRepo, baseRefName, ghOptions, executionScope).catch(
          () => undefined
        )
        return mapped
      }
      // Best-effort merge metadata must not trigger a REST fallback that drops latestReviews.
      try {
        const [mergeMetadata, stack] = await Promise.all([
          detectRepositoryMergeMetadata(ownerRepo, baseRefName, ghOptions, executionScope),
          mapped.state === 'open'
            ? getCachedGitHubPRStackSummary(ownerRepo, number, ghOptions, executionScope).then(
                (summary) => summary ?? null,
                () => undefined
              )
            : undefined
        ])
        // A stacked PR merges into the stack base, so its rules limit the methods. The queue flag
        // stays on the immediate base: here it would offer auto-merge, which stacks refuse.
        const { mergeMethodSettings } =
          stack && stack.baseRefName !== baseRefName
            ? await detectRepositoryMergeMetadata(
                ownerRepo,
                stack.baseRefName,
                ghOptions,
                executionScope
              )
            : mergeMetadata
        return {
          ...mapped,
          ...(stack !== undefined ? { stack } : {}),
          mergeQueueRequired: mergeMetadata.mergeQueueRequired,
          ...(mergeMetadata.autoMergeAllowed !== null
            ? { autoMergeAllowed: mergeMetadata.autoMergeAllowed }
            : {}),
          ...(mergeMetadata.viewerCanMerge !== null
            ? { viewerCanMerge: mergeMetadata.viewerCanMerge }
            : {}),
          ...(mergeMethodSettings
            ? {
                mergeMethodSettings: mergeMethodsForStackLookup(
                  mergeMethodSettings,
                  stack !== undefined
                )
              }
            : {})
        }
      } catch {
        return mapped
      }
    } catch (error) {
      if (readOptions.skipRestFallback) {
        throw error
      }
      const stdout = await revalidateGitHubRestJson(
        ownerRepo,
        `repos/${ownerRepo.owner}/${ownerRepo.repo}/pulls/${number}`,
        ghOptions
      )
      const mapped = await withCompletePRChecks(
        mapPullRequestWorkItem(JSON.parse(stdout) as Record<string, unknown>, ownerRepo),
        ownerRepo,
        number,
        ghOptions,
        readOptions
      )
      const reviewFields = await fetchPullRequestReviewFields(number, ownerRepo, ghOptions)
      return { ...mapped, ...reviewFields }
    }
  }

  if (connectionId) {
    // Refuse unresolved connection-backed identities instead of following ambient gh repository settings.
    return null
  }

  const { stdout } = await ghExecFileAsync(
    ['pr', 'view', String(number), '--json', WORK_ITEM_PR_DETAIL_JSON_FIELDS],
    ghOptions
  )
  return withCompletePRChecks(
    mapPullRequestWorkItem(JSON.parse(stdout) as Record<string, unknown>),
    null,
    number,
    ghOptions,
    readOptions
  )
}

export async function fetchPullRequestWorkItemFromCandidates(
  repoPath: string,
  number: number,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {},
  preference?: IssueSourcePreference,
  readOptions?: PRWorkItemReadOptions
): Promise<MainWorkItem | null> {
  const candidates = await resolvePullRequestLookupCandidates(
    repoPath,
    preference,
    connectionId,
    localGitOptions
  )
  if (candidates.length === 0) {
    if (preference === 'origin') {
      return null
    }
    return fetchPullRequestWorkItem(
      repoPath,
      null,
      number,
      connectionId,
      localGitOptions,
      readOptions
    )
  }
  let denied: unknown
  for (const candidate of candidates) {
    try {
      return await fetchPullRequestWorkItem(
        repoPath,
        candidate,
        number,
        connectionId,
        localGitOptions,
        readOptions
      )
    } catch (err) {
      const message = errorMessage(err)
      const classification = classifyGhError(message).type
      if (classification === 'permission_denied') {
        denied = err
      } else if (classification !== 'not_found') {
        throw err
      }
    }
  }
  if (readOptions?.rejectOnFailure && denied) {
    throw denied
  }
  return null
}
