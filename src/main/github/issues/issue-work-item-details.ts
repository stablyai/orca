import type { GitHubWorkItemDetails } from '#shared/github/work-items/work-item-types'
import type { AddedReplyField } from '#shared/rpc-contract/added-reply-field'
import { GITHUB_BODY_MEDIA_TYPE, githubBodyImageUrls } from '../attachments/body-image-urls'
import { hiddenCommentFields } from '../comments/hidden-comment-fields'
import type { GitHubIssueTimelineItem, PRComment } from '#shared/github/comments/comment-types'
import type { GitHubAssignableUser } from '#shared/github/pull-requests/pull-request-types'
import {
  ISSUE_COMMENTS_QUERY,
  ISSUE_DETAILS_QUERY,
  issueItemSchema,
  queryIssue
} from './issue-details-query'
import { mapIssueWorkItem } from '../client/map/work-item'
import { restIssueActor } from '../client/map/issue-actor'
import type { MainWorkItem } from '../client/map/work-item-field-coercion'
import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'
import {
  ghRepoExecOptions,
  githubRepoContext,
  type LocalGitExecOptions
} from '../repositories/github-repository-identity'

import { githubHostExecOptions } from '../repositories/github-repository-host'
import type { GitHubRepositoryIdentity as GitHubApiRepository } from '#shared/github/repositories/repository-identity'
import {
  collectIssueComments,
  laterCommentPageOptions,
  readRestIssueComments
} from './issue-comment-pages'
import { getIssueTimelineItems, withIssueClosers } from './issue-timeline'
import { readViewerLogin } from '../client/fetch/authenticated-viewer'
import { finishSource } from '../client/fetch/pr-conversation-pagination'
import { noteRepositoryRateLimitSpend, repositoryRateLimitGuard } from '../api/rate-limit'

export type CollapsedIssueDetails = {
  item?: MainWorkItem
  body: string
  bodyUnavailable?: boolean
  commentsLoaded?: boolean
  bodyImageUrls?: Record<string, string>
  comments: PRComment[]
  assignees: string[]
  assigneeUsers: GitHubAssignableUser[]
  participants: GitHubAssignableUser[]
  timelineItems: GitHubIssueTimelineItem[]
}

export async function getIssueDetailsViaGraphQL(
  repoPath: string,
  issueNumber: number,
  repository: GitHubApiRepository | null,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {},
  includeItem = false,
  fresh = false
): Promise<CollapsedIssueDetails | null> {
  const ghOptions = {
    ...ghRepoExecOptions(githubRepoContext(repoPath, connectionId, localGitOptions)),
    ...githubHostExecOptions(repository)
  }
  if (!repository) {
    return null
  }
  if (repositoryRateLimitGuard(repository, 'graphql', ghOptions).blocked) {
    return null
  }
  const laterPageOptions = laterCommentPageOptions(ghOptions, fresh)
  try {
    const timelinePromise = getIssueTimelineItems(repository, issueNumber, ghOptions, fresh)
    // Attach a handler immediately so early returns never emit an unhandled rejection; fresh still awaits timelinePromise.
    const safeTimelinePromise = timelinePromise.catch((): GitHubIssueTimelineItem[] => [])
    const issue = await queryIssue(
      repository,
      issueNumber,
      ghOptions,
      ISSUE_DETAILS_QUERY,
      '-F',
      `includeItem=${includeItem}`
    )
    if (!issue) {
      return null
    }
    if (fresh && (typeof issue.body !== 'string' || !Array.isArray(issue.comments?.nodes))) {
      return null
    }
    const toComments = (nodes: NonNullable<typeof issue.comments>['nodes']): Promise<PRComment[]> =>
      Promise.all(
        nodes
          .filter(
            (comment): comment is NonNullable<typeof comment> =>
              typeof comment?.databaseId === 'number'
          )
          .map(async (comment) => ({
            id: comment.databaseId as number,
            author: comment.author?.login ?? 'ghost',
            authorAvatarUrl: comment.author?.avatarUrl ?? '',
            body: comment.body ?? '',
            bodyImageUrls: await githubBodyImageUrls(comment.body, comment.bodyHTML),
            createdAt: comment.createdAt ?? '',
            url: comment.url ?? '',
            isBot: comment.author?.__typename === 'Bot',
            ...(comment.viewerDidAuthor === true
              ? ({ viewerDidAuthor: true } satisfies AddedReplyField<PRComment, 'viewerDidAuthor'>)
              : {}),
            ...hiddenCommentFields(comment)
          }))
      )
    const { comments, add } = collectIssueComments(fresh)
    const hasRoom = add(await toComments(issue.comments?.nodes ?? []))
    try {
      await finishSource(issue.comments, async (cursor) => {
        if (!hasRoom || repositoryRateLimitGuard(repository, 'graphql', ghOptions).blocked) {
          return undefined
        }
        const page = await queryIssue(
          repository,
          issueNumber,
          laterPageOptions,
          ISSUE_COMMENTS_QUERY,
          '-f',
          `cursor=${cursor}`
        )
        return page?.comments && add(await toComments(page.comments.nodes))
          ? page.comments
          : undefined
      })
    } catch (error) {
      // Opening keeps the pages already read; a refresh must be complete.
      if (fresh) {
        throw error
      }
    }
    const itemData = includeItem ? issueItemSchema.safeParse(issue) : undefined
    if (itemData?.success && itemData.data.number !== issueNumber) {
      return null
    }
    const assigneeUsers: GitHubAssignableUser[] = (issue.assignees?.nodes ?? [])
      .filter((assignee): assignee is { login: string; avatarUrl?: string; name?: string | null } =>
        Boolean(assignee?.login)
      )
      .map((assignee) => ({
        login: assignee.login,
        name: assignee.name ?? null,
        avatarUrl: assignee.avatarUrl ?? ''
      }))
    const participants: GitHubAssignableUser[] = (issue.participants?.nodes ?? [])
      .filter((user) => Boolean(user.login))
      .map((user) => ({
        login: user.login,
        name: user.name ?? null,
        avatarUrl: user.avatarUrl ?? ''
      }))
    const details: CollapsedIssueDetails = {
      ...(itemData?.success
        ? {
            item: mapIssueWorkItem(
              {
                ...itemData.data,
                state: itemData.data.state.toLowerCase(),
                user: restIssueActor(itemData.data.author),
                labels: itemData.data.labels.nodes,
                assignees: assigneeUsers
              },
              repository
            )
          }
        : {}),
      body: issue.body ?? '',
      bodyImageUrls: await githubBodyImageUrls(issue.body, issue.bodyHTML),
      comments: [...comments.values()],
      assignees: assigneeUsers.map((assignee) => assignee.login),
      assigneeUsers,
      participants,
      timelineItems: withIssueClosers(
        await (fresh ? timelinePromise : safeTimelinePromise),
        issue.timelineItems?.nodes ?? []
      )
    }
    return details
  } catch {
    return null
  }
}

type RestIssue = {
  body?: string | null
  body_html?: unknown
  assignees?: { login: string }[]
  comments?: number
}

const UNREAD_ISSUE_CONTENT = {
  body: '',
  bodyUnavailable: true,
  comments: [],
  assignees: [],
  timelineItems: []
}

export async function getIssueBodyAndComments(
  repoPath: string,
  issueNumber: number,
  repository: GitHubApiRepository | null,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {},
  fresh = false
): Promise<Omit<CollapsedIssueDetails, 'item' | 'assigneeUsers' | 'participants'>> {
  const ghOptions = {
    ...ghRepoExecOptions(githubRepoContext(repoPath, connectionId, localGitOptions)),
    ...githubHostExecOptions(repository)
  }
  try {
    if (repository) {
      if (repositoryRateLimitGuard(repository, 'core', ghOptions).blocked) {
        throw new Error('GitHub details unavailable')
      }
      noteRepositoryRateLimitSpend(repository, 'core', 3, ghOptions)
      const issueRead = ghExecFileAsync(
        [
          'api',
          '-H',
          GITHUB_BODY_MEDIA_TYPE,
          `repos/${repository.owner}/${repository.repo}/issues/${issueNumber}`
        ],
        ghOptions
      )
        .then(({ stdout }): RestIssue => JSON.parse(stdout))
        .catch((error: unknown) => (fresh ? Promise.reject(error) : null))
      const [issueResult, comments, timelineItems] = await Promise.all([
        issueRead,
        readRestIssueComments(
          repository,
          issueNumber,
          ghOptions,
          issueRead,
          readViewerLogin(ghOptions),
          fresh
        ),
        getIssueTimelineItems(repository, issueNumber, ghOptions, fresh)
      ])
      const issue: RestIssue = issueResult ?? {}
      if (fresh && !('body' in issue)) {
        throw new Error('GitHub details unavailable')
      }
      return {
        body: issue.body ?? '',
        ...(issueResult
          ? {}
          : ({ bodyUnavailable: true, commentsLoaded: true } satisfies AddedReplyField<
              GitHubWorkItemDetails,
              'bodyUnavailable' | 'commentsLoaded'
            >)),
        bodyImageUrls: await githubBodyImageUrls(issue.body, issue.body_html),
        comments,
        assignees: (issue.assignees ?? []).map((assignee) => assignee.login),
        timelineItems
      }
    }
    if (connectionId) {
      // A connection-backed lookup must not use ambient local GH_REPO/GH_HOST.
      return UNREAD_ISSUE_CONTENT
    }
    const { stdout } = await ghExecFileAsync(
      ['issue', 'view', String(issueNumber), '--json', 'body,comments,assignees'],
      ghOptions
    )
    const data: {
      body?: string
      comments?: {
        author: { login: string }
        body: string
        createdAt: string
        url: string
        viewerDidAuthor?: boolean
      }[]
      assignees?: { login: string }[]
    } = JSON.parse(stdout)
    const comments = (data.comments ?? []).map((comment, index): PRComment => ({
      id: index,
      author: comment.author?.login ?? 'ghost',
      authorAvatarUrl: '',
      body: comment.body ?? '',
      createdAt: comment.createdAt,
      url: comment.url ?? '',
      ...(comment.viewerDidAuthor === true
        ? ({ viewerDidAuthor: true } satisfies AddedReplyField<PRComment, 'viewerDidAuthor'>)
        : {})
    }))
    return {
      body: data.body ?? '',
      comments,
      assignees: (data.assignees ?? []).map((assignee) => assignee.login),
      timelineItems: []
    }
  } catch (error) {
    if (fresh) {
      throw error
    }
    return UNREAD_ISSUE_CONTENT
  }
}
