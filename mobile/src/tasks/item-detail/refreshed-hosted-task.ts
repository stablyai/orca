import type { ProviderCheckSummary } from '../../../../src/shared/github/pull-requests/pull-request-types'
import type { GitHubWorkItem, GitLabWorkItem } from '../mobile-tasks-provider-detail-types'
import type { TaskItem } from '../mobile-tasks-project-workspace-types'
import { createGitHubTask, createGitLabTask } from './mobile-tasks-item-mapping'

type GitLabHydratedStatus = Pick<GitLabWorkItem, 'reviewDecision' | 'reviewerCount'>

function gitLabHydrationUnchanged(
  source: GitLabWorkItem,
  summary: ProviderCheckSummary,
  status: GitLabHydratedStatus
): boolean {
  const current = source.checksSummary
  return (
    current?.state === summary.state &&
    current.total === summary.total &&
    current.passed === summary.passed &&
    current.failed === summary.failed &&
    current.cancelled === summary.cancelled &&
    current.pending === summary.pending &&
    current.neutral === summary.neutral &&
    current.scope === summary.scope &&
    (status.reviewDecision === undefined || source.reviewDecision === status.reviewDecision) &&
    (status.reviewerCount === undefined || source.reviewerCount === status.reviewerCount)
  )
}

const ROW_FIELDS = ['title', 'state', 'updatedAt'] as const
// One verdict: a row that takes only part of it can claim a pull request is able to merge.
const GITHUB_MERGE_FIELDS = [
  'mergeable',
  'mergeStateStatus',
  'reviewDecision',
  'mergeQueueRequired',
  'autoMergeEnabled',
  'checksSummary'
] as const

/** What the details read replaces what the row said; a field the host left out keeps the row's. */
function withFieldsRead<Source extends object, Key extends keyof Source>(
  source: Source,
  read: Partial<Pick<Source, Key>>,
  keys: readonly Key[]
): Source {
  let next = source
  for (const key of keys) {
    const value = read[key]
    if (value !== undefined && value !== source[key]) {
      next = { ...next, [key]: value }
    }
  }
  return next
}

type HostedTask<Provider> = Extract<TaskItem, { provider: Provider }>
type GitHubFieldsRead = Partial<
  Pick<GitHubWorkItem, (typeof ROW_FIELDS)[number] | (typeof GITHUB_MERGE_FIELDS)[number]>
>

function gitHubTaskWithRead(
  task: HostedTask<'github'>,
  read: GitHubFieldsRead,
  keys: readonly (keyof GitHubFieldsRead)[]
): HostedTask<'github'> {
  const checksSummary =
    read.checksSummary?.state === task.source.checksSummary?.state ? undefined : read.checksSummary
  const source = withFieldsRead(task.source, { ...read, checksSummary }, keys)
  return source === task.source
    ? task
    : createGitHubTask({ id: source.repoId, displayName: source.repoName }, source)
}

export function refreshedGitHubTask(
  task: HostedTask<'github'>,
  read: GitHubFieldsRead
): HostedTask<'github'> {
  return gitHubTaskWithRead(task, read, [...ROW_FIELDS, ...GITHUB_MERGE_FIELDS])
}

/** List reads leave the merge state out; such a row keeps showing none. */
export function refreshedGitHubRow(
  row: HostedTask<'github'>,
  read: GitHubFieldsRead
): HostedTask<'github'> {
  return row.source.mergeable === undefined && row.source.mergeStateStatus === undefined
    ? gitHubTaskWithRead(row, read, ROW_FIELDS)
    : refreshedGitHubTask(row, read)
}

export function refreshedGitLabTask(
  task: HostedTask<'gitlab'>,
  read: Partial<Pick<GitLabWorkItem, (typeof ROW_FIELDS)[number] | 'mergeable'>>,
  checksSummary: ProviderCheckSummary,
  status: GitLabHydratedStatus
): HostedTask<'gitlab'> {
  const source = withFieldsRead(task.source, read, [...ROW_FIELDS, 'mergeable'])
  return source === task.source && gitLabHydrationUnchanged(source, checksSummary, status)
    ? task
    : createGitLabTask(
        { id: source.repoId, displayName: source.repoName },
        { ...source, checksSummary, ...status }
      )
}

export function updateRows(rows: TaskItem[], update: (row: TaskItem) => TaskItem): TaskItem[] {
  const next = rows.map(update)
  return next.every((row, index) => row === rows[index]) ? rows : next
}
