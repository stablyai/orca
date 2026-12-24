import { GITHUB_BODY_MEDIA_TYPE, githubBodyImageUrls } from '../attachments/body-image-urls'
import type {
  GitHubIssueTimelineItem,
  PRComment
} from '../../../shared/github/comments/comment-types'
import type { GitHubAssignableUser } from '../../../shared/github/pull-requests/pull-request-types'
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
import type { GitHubRepositoryIdentity as GitHubApiRepository } from '../../../shared/github/repositories/repository-identity'
import { getIssueTimelineItems, withIssueClosers } from './issue-timeline'
import { readViewerLogin } from '../client/fetch/authenticated-viewer'
import { finishSource } from '../client/fetch/pr-conversation-pagination'
import { viewerAuthorship } from '../../source-control/comment-viewer-authorship'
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
    // A page that cannot be read throws, so the caller reads REST instead of showing a short thread.
    await finishSource(issue.comments, async (cursor) => {
      if (repositoryRateLimitGuard(repository, 'graphql', ghOptions).blocked) {
        return undefined
      }
      const page = await queryIssue(
        repository,
        issueNumber,
        ghOptions,
        ISSUE_COMMENTS_QUERY,
        '-f',
        `cursor=${cursor}`
      )
      return page?.comments
    })
    const itemData = includeItem ? issueItemSchema.safeParse(issue) : undefined
    if (itemData?.success && itemData.data.number !== issueNumber) {
      return null
    }
    const comments: PRComment[] = await Promise.all(
      (issue.comments?.nodes ?? [])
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
          ...(comment.viewerDidAuthor === true ? { viewerDidAuthor: true } : {})
        }))
    )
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
      comments,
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
      const [issueResult, commentsResult, timelineItems, viewerLogin] = await Promise.all([
        ghExecFileAsync(
          [
            'api',
            '-H',
            GITHUB_BODY_MEDIA_TYPE,
            `repos/${repository.owner}/${repository.repo}/issues/${issueNumber}`
          ],
          ghOptions
        ).catch((error: unknown) => (fresh ? Promise.reject(error) : null)),
        ghExecFileAsync(
          [
            'api',
            '-H',
            GITHUB_BODY_MEDIA_TYPE,
            // One comment per line, because gh before 2.48 has no --slurp.
            '--paginate',
            '--jq',
            '.[] | @json',
            `repos/${repository.owner}/${repository.repo}/issues/${issueNumber}/comments?per_page=100`
          ],
          ghOptions
        ),
        getIssueTimelineItems(repository, issueNumber, ghOptions, fresh),
        readViewerLogin(ghOptions)
      ])
      const issue: {
        body?: string | null
        body_html?: unknown
        assignees?: { login: string }[]
      } = issueResult ? JSON.parse(issueResult.stdout) : {}
      type RESTComment = {
        id: number
        user: { login: string; avatar_url: string; type?: string } | null
        body: string
        body_html?: unknown
        created_at: string
        html_url: string
      }
      if (fresh && !('body' in issue)) {
        throw new Error('GitHub details unavailable')
      }
      const parsedComments = commentsResult.stdout
        .split('\n')
        .filter(Boolean)
        .map((line): RESTComment => JSON.parse(line))
      const comments = await Promise.all(
        parsedComments.map(async (comment): Promise<PRComment> => ({
          id: comment.id,
          author: comment.user?.login ?? 'ghost',
          authorAvatarUrl: comment.user?.avatar_url ?? '',
          body: comment.body ?? '',
          bodyImageUrls: await githubBodyImageUrls(comment.body, comment.body_html),
          createdAt: comment.created_at,
          url: comment.html_url,
          isBot: comment.user?.type === 'Bot',
          ...viewerAuthorship(comment.user?.login, viewerLogin)
        }))
      )
      return {
        body: issue.body ?? '',
        ...(issueResult ? {} : { bodyUnavailable: true, commentsLoaded: true }),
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
      ...(comment.viewerDidAuthor === true ? { viewerDidAuthor: true } : {})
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
