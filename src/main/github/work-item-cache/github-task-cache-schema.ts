import { z } from 'zod'
import {
  GITHUB_ISSUE_STATE_REASONS,
  type GitHubWorkItem
} from '#shared/github/work-items/work-item-types'
import {
  GITHUB_TASK_CACHE_STATES,
  type GitHubTaskCacheState
} from '#shared/github/work-items/github-task-cache-types'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { sortWorkItemsByNumber } from '#shared/work-items/work-item-order'

type MainWorkItem = Omit<GitHubWorkItem, 'repoId'>

export const GITHUB_TASK_CACHE_SCHEMA_VERSION = 1

const MAX_TITLE_CHARS = 512
const MAX_URL_CHARS = 1024
// Match GraphQL issue page association caps (labels/assignees first: 100) so normal issues keep all filters intact.
const MAX_LABELS = 100
const MAX_ASSIGNEES = 100

const cachedAssigneeSchema = lazyZodSchema(() =>
  z.object({
    login: z.string(),
    name: z.string().nullable(),
    avatarUrl: z.string()
  })
)

const cachedIssueSchema = lazyZodSchema(() =>
  z.object({
    id: z.string(),
    type: z.literal('issue'),
    number: z.number().int().positive(),
    title: z.string(),
    state: z.enum(['open', 'closed']),
    stateReason: z.enum(GITHUB_ISSUE_STATE_REASONS).nullable().optional(),
    url: z.string(),
    labels: z.array(z.string()),
    labelsTruncated: z.boolean().optional(),
    labelColors: z.record(z.string(), z.string()).optional(),
    updatedAt: z.string(),
    createdAt: z.string().optional(),
    author: z.string().nullable(),
    authorAvatarUrl: z.string().optional(),
    commentCount: z.number().int().nonnegative().optional(),
    openBlockerCount: z.number().int().positive().optional(),
    assignees: z.array(cachedAssigneeSchema).optional(),
    assigneesTruncated: z.boolean().optional(),
    apiHost: z.string().optional(),
    repo: z.string()
  })
)

const cachedEntrySchema = lazyZodSchema(() =>
  z.object({
    accountScope: z.string(),
    repoKey: z.string(),
    state: z.enum(GITHUB_TASK_CACHE_STATES),
    fetchedAt: z.number().finite(),
    complete: z.boolean(),
    items: z.array(cachedIssueSchema)
  })
)

export const persistedCacheSchema = lazyZodSchema(() =>
  z.object({
    version: z.literal(GITHUB_TASK_CACHE_SCHEMA_VERSION),
    entries: z.record(z.string(), cachedEntrySchema),
    invalidatedAt: z.record(z.string(), z.number().finite()).optional(),
    invalidatedRepos: z.record(z.string(), z.number().finite()).optional()
  })
)

type CachedGitHubTaskIssue = z.infer<typeof cachedIssueSchema>

export type GitHubTaskCacheEntry = {
  accountScope: string
  repoKey: string
  state: GitHubTaskCacheState
  fetchedAt: number
  complete: boolean
  items: CachedGitHubTaskIssue[]
}

function sanitizeCachedIssue(item: MainWorkItem, repoKey: string): CachedGitHubTaskIssue | null {
  if (item.type !== 'issue' || !Number.isSafeInteger(item.number) || item.number <= 0) {
    return null
  }
  const labelsTruncated = item.labels.length > MAX_LABELS
  const labels = item.labels.slice(0, MAX_LABELS)
  const labelColors = item.labelColors
    ? Object.fromEntries(
        labels
          .map((label) => [label, item.labelColors?.[label]])
          .filter((entry): entry is [string, string] => typeof entry[1] === 'string')
      )
    : undefined
  const assigneesTruncated = (item.assignees?.length ?? 0) > MAX_ASSIGNEES
  const assignees = item.assignees?.slice(0, MAX_ASSIGNEES).map((assignee) => ({
    login: assignee.login,
    name: assignee.name ?? null,
    avatarUrl: assignee.avatarUrl ?? ''
  }))
  const stateReason =
    item.stateReason === null
      ? null
      : GITHUB_ISSUE_STATE_REASONS.find((reason) => reason === item.stateReason)
  return {
    id: item.id,
    type: 'issue',
    number: item.number,
    title: item.title.slice(0, MAX_TITLE_CHARS),
    state: item.state === 'closed' ? 'closed' : 'open',
    ...(stateReason !== undefined ? { stateReason } : {}),
    url: item.url.slice(0, MAX_URL_CHARS),
    labels,
    ...(labelsTruncated ? { labelsTruncated: true } : {}),
    ...(labelColors && Object.keys(labelColors).length > 0 ? { labelColors } : {}),
    updatedAt: item.updatedAt,
    ...(item.createdAt ? { createdAt: item.createdAt } : {}),
    author: item.author ?? null,
    ...(item.authorAvatarUrl ? { authorAvatarUrl: item.authorAvatarUrl } : {}),
    ...(typeof item.commentCount === 'number' && item.commentCount >= 0
      ? { commentCount: Math.floor(item.commentCount) }
      : {}),
    ...(typeof item.openBlockerCount === 'number' && item.openBlockerCount > 0
      ? { openBlockerCount: Math.floor(item.openBlockerCount) }
      : {}),
    ...(assignees ? { assignees } : {}),
    ...(assigneesTruncated ? { assigneesTruncated: true } : {}),
    ...(item.apiHost ? { apiHost: item.apiHost } : {}),
    repo: repoKey
  }
}

export function toMainWorkItem(cached: CachedGitHubTaskIssue): MainWorkItem {
  const item: Omit<GitHubWorkItem, 'repoId'> = {
    id: cached.id,
    type: 'issue',
    number: cached.number,
    title: cached.title,
    state: cached.state,
    ...(cached.stateReason !== undefined ? { stateReason: cached.stateReason } : {}),
    url: cached.url,
    labels: [...cached.labels],
    ...(cached.labelColors ? { labelColors: { ...cached.labelColors } } : {}),
    updatedAt: cached.updatedAt,
    ...(cached.createdAt ? { createdAt: cached.createdAt } : {}),
    author: cached.author,
    ...(cached.authorAvatarUrl ? { authorAvatarUrl: cached.authorAvatarUrl } : {}),
    ...(cached.commentCount !== undefined ? { commentCount: cached.commentCount } : {}),
    ...(cached.openBlockerCount !== undefined ? { openBlockerCount: cached.openBlockerCount } : {}),
    ...(cached.assignees
      ? { assignees: cached.assignees.map((assignee) => ({ ...assignee })) }
      : {}),
    ...(cached.apiHost ? { apiHost: cached.apiHost } : {})
  }
  return item
}

export function deduplicateAndCapIssues(
  items: readonly MainWorkItem[],
  repoKey: string,
  maxIssuesPerEntry: number
): CachedGitHubTaskIssue[] {
  const byNumber = new Map<number, CachedGitHubTaskIssue>()
  for (const item of items) {
    const sanitized = sanitizeCachedIssue(item, repoKey)
    if (sanitized) {
      byNumber.set(sanitized.number, sanitized)
    }
  }
  return sortWorkItemsByNumber([...byNumber.values()]).slice(0, maxIssuesPerEntry)
}
