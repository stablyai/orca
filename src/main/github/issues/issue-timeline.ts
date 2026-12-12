import type {
  GitHubIssueTimelineItem,
  GitHubIssueTimelineTarget,
  GitHubTimelineReviewState
} from '../../../shared/github/comments/comment-types'
import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'
import type { GitHubRepositoryIdentity as GitHubApiRepository } from '../../../shared/github/repositories/repository-identity'
import type { GitHubRepoExecOptions } from '../repositories/github-api-repository'
import { githubHostExecOptions } from '../repositories/github-repository-host'
import { noteRepositoryRateLimitSpend, repositoryRateLimitGuard } from '../api/rate-limit'

const MAX_ISSUE_TIMELINE_ITEMS = 300
const MAX_ISSUE_TIMELINE_PAGES = 3
const GITHUB_REST_PAGE_SIZE = 100

export type TimelineReadOptions = {
  includePullRequestEvents?: boolean
  maxPages?: number
}

type RestTimelineUser = {
  login?: string | null
  avatar_url?: string | null
}

type RestTimelineGitActor = {
  name?: string | null
  email?: string | null
  date?: string | null
}

type RestTimelineIssue = {
  number?: number | null
  title?: string | null
  html_url?: string | null
  repository?: {
    name?: string | null
    owner?: { login?: string | null } | null
  } | null
  pull_request?: unknown
}

export type RestTimelineEvent = {
  id?: number | string | null
  node_id?: string | null
  event?: string | null
  actor?: RestTimelineUser | null
  user?: RestTimelineUser | null
  review_requester?: RestTimelineUser | null
  assignee?: RestTimelineUser | null
  requested_reviewer?: RestTimelineUser | null
  requested_team?: { name?: string | null; slug?: string | null } | null
  author?: RestTimelineGitActor | null
  committer?: RestTimelineGitActor | null
  created_at?: string | null
  submitted_at?: string | null
  sha?: string | null
  commit_id?: string | null
  message?: string | null
  html_url?: string | null
  state?: string | null
  label?: { name?: string | null; color?: string | null } | null
  source?: { issue?: RestTimelineIssue | null } | null
  closer?: RestTimelineIssue | null
  state_reason?: string | null
  project_card?: {
    column_name?: string | null
    previous_column_name?: string | null
    project_url?: string | null
  } | null
  project?: { name?: string | null } | null
  project_column_name?: string | null
  previous_column_name?: string | null
}

function isSupportedTimelineEvent(
  eventName: string | null | undefined,
  includePullRequestEvents = false
): eventName is GitHubIssueTimelineItem['event'] {
  if (
    eventName === 'assigned' ||
    eventName === 'unassigned' ||
    eventName === 'mentioned' ||
    eventName === 'cross-referenced' ||
    eventName === 'closed' ||
    eventName === 'reopened' ||
    eventName === 'moved_columns_in_project'
  ) {
    return true
  }
  return (
    includePullRequestEvents &&
    (eventName === 'committed' ||
      eventName === 'review_requested' ||
      eventName === 'reviewed' ||
      eventName === 'merged' ||
      eventName === 'ready_for_review' ||
      eventName === 'convert_to_draft' ||
      eventName === 'head_ref_force_pushed' ||
      eventName === 'labeled')
  )
}

function mapTimelineTarget(
  issue: RestTimelineIssue | null | undefined
): GitHubIssueTimelineTarget | undefined {
  if (!issue || typeof issue.number !== 'number' || !issue.html_url) {
    return undefined
  }
  const owner = issue.repository?.owner?.login
  const repo = issue.repository?.name
  return {
    type: issue.pull_request ? 'pr' : 'issue',
    number: issue.number,
    title: issue.title ?? '',
    url: issue.html_url,
    repository: owner && repo ? `${owner}/${repo}` : undefined
  }
}

function getTimelineActor(event: RestTimelineEvent): { login: string; avatarUrl: string } {
  const actor = event.actor ?? event.user ?? event.review_requester
  if (actor?.login) {
    return {
      login: actor.login,
      avatarUrl: actor.avatar_url ?? ''
    }
  }
  return {
    login: event.author?.name || event.committer?.name || 'ghost',
    avatarUrl: ''
  }
}

function parseReviewState(state: string | null | undefined): GitHubTimelineReviewState | null {
  const normalized = state?.toLowerCase()
  if (
    normalized === 'approved' ||
    normalized === 'changes_requested' ||
    normalized === 'commented' ||
    normalized === 'dismissed'
  ) {
    return normalized
  }
  return null
}

function firstCommitLine(message: string | null | undefined): string | undefined {
  const line = message?.split(/\r?\n/, 1)[0]?.trim()
  return line || undefined
}

export function mapRestTimelineEvent(
  event: RestTimelineEvent,
  options?: Pick<TimelineReadOptions, 'includePullRequestEvents'>
): GitHubIssueTimelineItem | null {
  const eventName = event.event
  const createdAt =
    event.created_at ?? event.submitted_at ?? event.committer?.date ?? event.author?.date
  if (!isSupportedTimelineEvent(eventName, options?.includePullRequestEvents) || !createdAt) {
    return null
  }
  const actor = getTimelineActor(event)
  const id = String(event.node_id ?? event.id ?? event.sha ?? `${eventName}:${createdAt}`)
  const base = {
    id,
    event: eventName,
    actor: actor.login,
    actorAvatarUrl: actor.avatarUrl,
    createdAt
  }
  if (eventName === 'assigned' || eventName === 'unassigned') {
    return { ...base, assignee: event.assignee?.login ?? undefined }
  }
  if (eventName === 'mentioned' || eventName === 'cross-referenced') {
    return { ...base, source: mapTimelineTarget(event.source?.issue) }
  }
  if (eventName === 'closed') {
    return {
      ...base,
      stateReason: event.state_reason ?? null,
      closer: mapTimelineTarget(event.closer ?? event.source?.issue)
    }
  }
  if (eventName === 'moved_columns_in_project') {
    return {
      ...base,
      previousColumnName:
        event.previous_column_name ?? event.project_card?.previous_column_name ?? null,
      columnName: event.project_column_name ?? event.project_card?.column_name ?? null,
      projectName: event.project?.name ?? null
    }
  }
  if (eventName === 'committed') {
    return {
      ...base,
      commitSha: event.sha ?? event.commit_id ?? undefined,
      commitMessage: firstCommitLine(event.message),
      commitUrl: event.html_url ?? undefined
    }
  }
  if (eventName === 'review_requested') {
    return {
      ...base,
      requestedReviewer:
        event.requested_reviewer?.login ??
        event.requested_team?.name ??
        event.requested_team?.slug ??
        undefined
    }
  }
  if (eventName === 'reviewed') {
    const reviewState = parseReviewState(event.state)
    if (!reviewState) {
      return null
    }
    return { ...base, reviewState }
  }
  if (eventName === 'merged' || eventName === 'head_ref_force_pushed') {
    return { ...base, commitSha: event.commit_id ?? event.sha ?? undefined }
  }
  if (eventName === 'labeled') {
    return {
      ...base,
      labelName: event.label?.name ?? undefined,
      labelColor: event.label?.color ?? undefined
    }
  }
  return base
}

function parseRestTimelineEventLines(stdout: string, strict = false): RestTimelineEvent[] {
  const events: RestTimelineEvent[] = []
  for (const line of stdout.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) {
      continue
    }
    try {
      const parsed = JSON.parse(trimmed) as unknown
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        events.push(parsed)
      }
    } catch {
      if (strict) {
        throw new Error('GitHub timeline unavailable')
      }
      // Timeline activity is auxiliary to ordinary issue details.
    }
  }
  return events
}

export async function getIssueTimelineItems(
  repository: GitHubApiRepository,
  issueNumber: number,
  ghOptions: GitHubRepoExecOptions,
  fresh = false,
  options?: TimelineReadOptions
): Promise<GitHubIssueTimelineItem[]> {
  const maxPages = Math.max(1, options?.maxPages ?? MAX_ISSUE_TIMELINE_PAGES)
  try {
    const items: GitHubIssueTimelineItem[] = []
    for (let page = 1; page <= maxPages && items.length < MAX_ISSUE_TIMELINE_ITEMS; page += 1) {
      if (repositoryRateLimitGuard(repository, 'core', ghOptions).blocked) {
        if (fresh) {
          throw new Error('GitHub timeline unavailable')
        }
        return items
      }
      noteRepositoryRateLimitSpend(repository, 'core', 1, ghOptions)
      const { stdout } = await ghExecFileAsync(
        [
          'api',
          ...(fresh ? [] : ['--cache', '60s']),
          `repos/${repository.owner}/${repository.repo}/issues/${issueNumber}/timeline?per_page=${GITHUB_REST_PAGE_SIZE}&page=${page}`,
          '--jq',
          '.[] | @json'
        ],
        { ...ghOptions, ...githubHostExecOptions(repository) }
      )
      const pageEvents = parseRestTimelineEventLines(stdout, fresh)
      for (const event of pageEvents) {
        const item = mapRestTimelineEvent(event, options)
        if (!item) {
          continue
        }
        items.push(item)
        if (items.length === MAX_ISSUE_TIMELINE_ITEMS) {
          break
        }
      }
      if (pageEvents.length < GITHUB_REST_PAGE_SIZE) {
        break
      }
    }
    return items
  } catch (error) {
    if (fresh) {
      throw error
    }
    return []
  }
}
