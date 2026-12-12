import type { GhAccountBinding } from '../../../shared/github/accounts/account-binding'
import {
  ghRepoExecOptions,
  githubRepoContext,
  withGitHubRepoExecution,
  type LocalGitExecOptions
} from '../repositories/github-repository-identity'
import { normalizePRCheckHeadSha } from '../../../shared/github/checks/pr-check-head'

import type { GitHubWorkItemDetails } from '../../../shared/github/work-items/work-item-types'
import type { IssueSourcePreference } from '../../../shared/repository/repo-types'
import type { PRChecksObservation } from '../client/check/pr-checks-last-outcome'
import { getPRChecksForDetails } from './work-item-pr-checks'
import { ownerRepoFromPullRequestUrl } from '../client/github-exec-scope'
import { getPRComments } from '../client/fetch/get-pr-comments'
import {
  getWorkItemWithRepository,
  getWorkItemWithExactRepository
} from '../client/fetch/get-work-item'
import { acquire, release } from '../execution/github-operation-slots'

import { resolveGitHubRepoExecution } from '../repositories/github-api-repository'
import type { GitHubRepositoryIdentity as GitHubApiRepository } from '../../../shared/github/repositories/repository-identity'
import { isValidGitHubApiRepository } from '../repositories/github-api-repository-validation'
import {
  getIssueBodyAndComments,
  getIssueDetailsViaGraphQL
} from '../issues/issue-work-item-details'
import { getIssueTimelineItems } from '../issues/issue-timeline'
import {
  getPRFiles,
  getPRMetadata,
  mergePRFileViewedStates
} from '../pull-requests/files/pull-request-file-data'
import { getPRDetailContext } from '../pull-requests/files/pull-request-detail-context'

import {
  enrichItemDisplayAvatars,
  getMentionParticipants,
  getWorkItemParticipants
} from './work-item-participants'

async function withWorkItemDetailsPermit<T>(operation: () => Promise<T>): Promise<T> {
  await acquire()
  try {
    return await operation()
  } finally {
    release()
  }
}

export async function getWorkItemDetails(
  repoPath: string,
  number: number,
  type?: 'issue' | 'pr',
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {},
  preference?: IssueSourcePreference,
  repositoryOverride?: unknown,
  // Only an explicit Refresh asks for uncached reads whose required parts fail instead of collapsing to empty.
  canonical = false,
  expectedGhAccount?: GhAccountBinding | null,
  options?: { skipChecksAndComments?: boolean }
): Promise<GitHubWorkItemDetails | null> {
  return withGitHubRepoExecution(
    repoPath,
    connectionId,
    localGitOptions,
    async () => {
      let repositoryTarget: GitHubApiRepository | null = null
      if (type && repositoryOverride != null) {
        if (!isValidGitHubApiRepository(repositoryOverride)) {
          return null
        }
        repositoryTarget = (
          await resolveGitHubRepoExecution(
            repoPath,
            repositoryOverride,
            connectionId,
            localGitOptions
          )
        ).ownerRepo
        if (!repositoryTarget) {
          return null
        }
      }
      const {
        item,
        repository: selectedRepository,
        issueDetails
      } = repositoryTarget
        ? await getWorkItemWithExactRepository(
            repoPath,
            repositoryTarget,
            number,
            type === 'pr' ? 'pr' : 'issue',
            connectionId,
            localGitOptions,
            { issueDetails: { fresh: canonical }, includeChecksSummary: false }
          )
        : await getWorkItemWithRepository(
            repoPath,
            number,
            type,
            connectionId,
            localGitOptions,
            preference,
            { includeIssueDetails: type === 'issue' && !canonical, includeChecksSummary: false }
          )
      if (!item) {
        return null
      }

      // The clone selects execution; an addressed item selects every detail read.
      const resolvedRepository =
        item.type === 'issue' || repositoryTarget
          ? selectedRepository
          : (
              await resolveGitHubRepoExecution(
                repoPath,
                item.prRepo ?? ownerRepoFromPullRequestUrl(item.url),
                connectionId,
                localGitOptions
              )
            ).ownerRepo

      if (item.type === 'issue') {
        return withWorkItemDetailsPermit(async () => {
          const collapsed =
            issueDetails === undefined
              ? await getIssueDetailsViaGraphQL(
                  repoPath,
                  item.number,
                  resolvedRepository,
                  connectionId,
                  localGitOptions,
                  false,
                  canonical
                )
              : issueDetails
          if (collapsed) {
            return {
              item: enrichItemDisplayAvatars(item, [
                ...collapsed.participants,
                ...collapsed.assigneeUsers
              ]),
              body: collapsed.body,
              bodyImageUrls: collapsed.bodyImageUrls,
              comments: collapsed.comments,
              assignees: item.assignees?.map((user) => user.login) ?? collapsed.assignees,
              participants: collapsed.participants,
              timelineItems: collapsed.timelineItems
            }
          }
          const [{ body, bodyImageUrls, comments, assignees, timelineItems }, participants] =
            await Promise.all([
              getIssueBodyAndComments(
                repoPath,
                item.number,
                resolvedRepository,
                connectionId,
                localGitOptions,
                canonical
              ),
              getWorkItemParticipants(
                repoPath,
                item,
                resolvedRepository,
                connectionId,
                localGitOptions
              )
            ])
          const mentionParticipants = await getMentionParticipants(
            repoPath,
            item,
            comments,
            participants,
            resolvedRepository,
            connectionId,
            localGitOptions
          )
          return {
            item: enrichItemDisplayAvatars(item, mentionParticipants),
            body,
            bodyImageUrls,
            comments,
            assignees: item.assignees?.map((user) => user.login) ?? assignees,
            participants: mentionParticipants,
            timelineItems
          }
        })
      }

      // Nested client reads own their semaphore permits, so they stay outside these permits.
      const detailContext = withWorkItemDetailsPermit(() =>
        getPRDetailContext(repoPath, item.number, resolvedRepository, connectionId, localGitOptions)
      )
      const prTimelineOptions = ghRepoExecOptions(
        githubRepoContext(repoPath, connectionId, localGitOptions)
      )
      const localExtra = Object.keys(localGitOptions).length > 0 ? [localGitOptions] : []
      const [{ viewedStates, participants }, metadata, files, comments, timelineItems] =
        await Promise.all([
          detailContext,
          detailContext.then(
            ({ metadata }) =>
              metadata ??
              withWorkItemDetailsPermit(() =>
                getPRMetadata(
                  repoPath,
                  item.number,
                  resolvedRepository,
                  connectionId,
                  localGitOptions
                )
              )
          ),
          withWorkItemDetailsPermit(() =>
            getPRFiles(repoPath, item.number, resolvedRepository, connectionId, localGitOptions, {
              noCache: canonical
            })
          ),
          !options?.skipChecksAndComments && resolvedRepository
            ? getPRComments(
                repoPath,
                item.number,
                // An explicit refresh must not join or reuse a read that started before it.
                { prRepo: resolvedRepository, noCache: canonical },
                connectionId,
                ...localExtra
              )
            : Promise.resolve([]),
          options?.skipChecksAndComments && resolvedRepository
            ? withWorkItemDetailsPermit(() =>
                getIssueTimelineItems(
                  resolvedRepository,
                  item.number,
                  prTimelineOptions,
                  canonical,
                  { includePullRequestEvents: true, maxPages: 1 }
                )
              ).catch(() => [])
            : Promise.resolve(undefined)
        ])

      const headSha = metadata.headSha ?? item.headSha
      const [mentionParticipants, { checks, summary }] = await Promise.all([
        withWorkItemDetailsPermit(() =>
          getMentionParticipants(
            repoPath,
            item,
            comments,
            participants,
            resolvedRepository,
            connectionId,
            localGitOptions
          )
        ),
        options?.skipChecksAndComments
          ? Promise.resolve<PRChecksObservation>({ checks: [] })
          : getPRChecksForDetails(
              repoPath,
              item.number,
              headSha,
              resolvedRepository,
              canonical,
              connectionId,
              localGitOptions
            )
      ])

      return {
        item: enrichItemDisplayAvatars(
          {
            ...item,
            ...(resolvedRepository ? { prRepo: resolvedRepository } : {}),
            checksSummary:
              summary &&
              item.number === number &&
              summary.headSha === normalizePRCheckHeadSha(headSha) &&
              summary.headSha === normalizePRCheckHeadSha(item.headSha)
                ? summary.value
                : undefined
          },
          mentionParticipants
        ),
        body: metadata.body,
        bodyImageUrls: metadata.bodyImageUrls,
        comments,
        ...(timelineItems !== undefined ? { timelineItems } : {}),
        headSha: metadata.headSha,
        baseSha: metadata.baseSha,
        pullRequestId: viewedStates?.pullRequestId,
        checks,
        files: files === null ? undefined : mergePRFileViewedStates(files, viewedStates),
        filesUnavailable: files === null,
        participants: mentionParticipants
      }
    },
    expectedGhAccount
  )
}
