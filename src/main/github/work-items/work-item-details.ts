import type { GhAccountBinding } from '../../../shared/github/accounts/account-binding'
import {
  withGitHubRepoExecution,
  type LocalGitExecOptions
} from '../repositories/github-repository-identity'
import { normalizePRCheckHeadSha } from '../../../shared/github/checks/pr-check-head'

import type { GitHubWorkItemDetails } from '../../../shared/github/work-items/work-item-types'
import type { IssueSourcePreference } from '../../../shared/repository/repo-types'
import { getPRChecksObservation } from '../client/check/get-pr-checks'
import type { PRChecksObservation } from '../client/check/pr-checks-last-outcome'
import { ownerRepoFromPullRequestUrl } from '../client/github-exec-scope'
import { getAvailablePRComments } from '../client/fetch/get-pr-comments'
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
import {
  getPRFiles,
  getPRMetadata,
  mergePRFileViewedStates
} from '../pull-requests/files/pull-request-file-data'
import {
  getPRDetailContext,
  withStandingReviewVerdicts
} from '../pull-requests/files/pull-request-detail-context'

import {
  enrichItemDisplayAvatars,
  getMentionParticipants,
  getWorkItemParticipants
} from './work-item-participants'

function localGitOptionArgs(options: LocalGitExecOptions = {}): [] | [LocalGitExecOptions] {
  return Object.keys(options).length > 0 ? [options] : []
}

async function withWorkItemDetailsPermit<T>(operation: () => Promise<T>): Promise<T> {
  await acquire()
  try {
    return await operation()
  } finally {
    release()
  }
}

async function getPRChecksForDetails(
  repoPath: string,
  prNumber: number,
  headSha: string | undefined,
  repository: GitHubApiRepository | null,
  canonical: boolean,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<PRChecksObservation> {
  if (!repository) {
    return { checks: [] }
  }
  try {
    return await getPRChecksObservation(
      repoPath,
      prNumber,
      headSha,
      repository,
      { noCache: true, userRefresh: canonical },
      connectionId,
      ...localGitOptionArgs(localGitOptions)
    )
  } catch (error) {
    console.warn('getWorkItemDetails PR checks failed:', error)
    return { checks: [] }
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
  expectedGhAccount?: GhAccountBinding | null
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
            {
              issueDetails: { fresh: canonical },
              includeChecksSummary: false,
              // A null issue means the target is unavailable. Keep transient failures distinct.
              rejectOnFailure: type === 'issue'
            }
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
          const [{ comments, assignees, ...issueContent }, participants] = await Promise.all([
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
            ...issueContent,
            comments,
            assignees: item.assignees?.map((user) => user.login) ?? assignees,
            participants: mentionParticipants
          }
        })
      }

      // Nested client reads own their semaphore permits, so they stay outside these permits.
      const detailContext = withWorkItemDetailsPermit(() =>
        getPRDetailContext(repoPath, item.number, resolvedRepository, connectionId, localGitOptions)
      )
      const detailMetadata = detailContext.then(async ({ metadata, needsRenderedBody }) => {
        if (metadata && !needsRenderedBody) {
          return metadata
        }
        const rendered = await withWorkItemDetailsPermit(() =>
          getPRMetadata(repoPath, item.number, resolvedRepository, connectionId, localGitOptions)
        )
        // Files are read after the context, so a head from this later read could be newer than them.
        return rendered.bodyUnavailable && metadata
          ? metadata
          : { ...rendered, ...metadata, body: rendered.body }
      })
      const headPinned = detailContext.then(({ metadata }) => metadata ?? detailMetadata)
      const [context, metadata, files, commentsRead] = await Promise.all([
        detailContext,
        detailMetadata,
        // Read fresh paths after pinning the head. Approval rechecks that same head before sending.
        headPinned.then(() =>
          withWorkItemDetailsPermit(() =>
            getPRFiles(repoPath, item.number, resolvedRepository, connectionId, localGitOptions, {
              noCache: true
            })
          )
        ),
        resolvedRepository
          ? getAvailablePRComments(
              repoPath,
              item.number,
              // An explicit refresh must not join or reuse a read that started before it.
              { prRepo: resolvedRepository, noCache: canonical },
              connectionId,
              ...localGitOptionArgs(localGitOptions)
            )
          : { comments: [] }
      ])
      const { viewedStates, participants, standingVerdicts, viewerReview } = context

      const headSha = metadata.headSha ?? item.headSha
      const [mentionParticipants, { checks, summary }] = await Promise.all([
        withWorkItemDetailsPermit(() =>
          getMentionParticipants(
            repoPath,
            item,
            commentsRead.comments,
            participants,
            resolvedRepository,
            connectionId,
            localGitOptions
          )
        ),
        getPRChecksForDetails(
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
            ...withStandingReviewVerdicts(item, standingVerdicts),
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
        bodyUnavailable: metadata.bodyUnavailable,
        bodyImageUrls: metadata.bodyImageUrls,
        ...commentsRead,
        headSha: metadata.headSha,
        baseSha: metadata.baseSha,
        pullRequestId: viewedStates?.pullRequestId,
        viewerReview,
        checks,
        files: files === null ? undefined : mergePRFileViewedStates(files, viewedStates),
        filesUnavailable: files === null,
        participants: mentionParticipants
      }
    },
    expectedGhAccount
  )
}
