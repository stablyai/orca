import { translate } from '../../i18n/mobile-i18n'
import { withGitHubTargetOperation } from '../../source-control/review/github-operations/github-work-item-operation'
import { githubTaskKey, requireGitHubTaskTarget, sameGitHubTask } from './github-task-identity'
import {
  matchesGitHubWorkItemTarget,
  GitHubWorkItemTargetError
} from '../../../../src/shared/github/work-items/work-item-target'
import type { ProviderCheckSummary } from '../../../../src/shared/github/pull-requests/pull-request-types'
import type { GitHubWorkItem, GitLabWorkItem } from '../mobile-tasks-provider-detail-types'
import type { ItemDetailMetadataEffectsModel } from './use-mobile-tasks-item-detail-metadata-effects'
import { fetchJiraIssueDetail } from '../providers/jira/mobile-jira-task-source'
import {
  createGitHubTask,
  createGitLabTask,
  createJiraTask,
  createLinearTask
} from './mobile-tasks-item-mapping'
import type { HostedReviewDecision } from '../../../../src/shared/source-control/hosted-review/hosted-review-contracts'
import { buildGitLabCheckSummary } from '../hosted-review/gitlab-check-summary'
import { useEffect, useRef } from 'react'
import type { TaskItem } from '../mobile-tasks-project-workspace-types'

import {
  githubItemDetailRead,
  gitlabItemDetailRead,
  linearIssueCommentsRead,
  linearIssueRead
} from './mobile-task-item-detail-operations'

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

/** What the details read replaces what the row said; a field the host left out keeps the row's. */
function withFieldsRead<
  Source extends Pick<
    GitHubWorkItem | GitLabWorkItem,
    'title' | 'state' | 'updatedAt' | 'mergeable'
  >
>(
  source: Source,
  read: Partial<Pick<Source, 'title' | 'state' | 'updatedAt' | 'mergeable'>>
): Source {
  const {
    title = source.title,
    state = source.state,
    updatedAt = source.updatedAt,
    mergeable = source.mergeable
  } = read
  return title === source.title &&
    state === source.state &&
    updatedAt === source.updatedAt &&
    mergeable === source.mergeable
    ? source
    : { ...source, title, state, updatedAt, mergeable }
}

function updateRows(rows: TaskItem[], update: (row: TaskItem) => TaskItem): TaskItem[] {
  const next = rows.map(update)
  return next.every((row, index) => row === rows[index]) ? rows : next
}

export type ItemDetailLoadingInput = Pick<
  ItemDetailMetadataEffectsModel,
  | 'detailRequestItem'
  | 'client'
  | 'detailRefreshSeq'
  | 'detailRefreshRequested'
  | 'hydrateActionItem'
  | 'setDetailError'
  | 'setDetailLoading'
  | 'setDetailPayload'
  | 'setItems'
  | 'tasksSupported'
>

export function useMobileTasksItemDetailLoading<Model extends ItemDetailLoadingInput>(
  model: Model
) {
  const {
    detailRequestItem: actionItem,
    client,
    detailRefreshSeq,
    detailRefreshRequested,
    hydrateActionItem,
    setDetailError,
    setDetailLoading,
    setDetailPayload,
    setItems,
    tasksSupported
  } = model
  const lastLoadedItem = useRef<typeof actionItem>(null)
  useEffect(() => {
    if (!actionItem) {
      // Closing ends the open; reopening the same item is a new one.
      lastLoadedItem.current = null
    }
    if (!tasksSupported || !actionItem || !client) {
      setDetailPayload(null)
      setDetailLoading(false)
      setDetailError('')
      return
    }

    let stale = false
    const canonical = detailRefreshRequested.current
    detailRefreshRequested.current = false
    // Opening an item or the user's refresh may start its stopped WSL distro; a reconnect reload may not.
    const wakeWslDistro = canonical || lastLoadedItem.current !== actionItem
    lastLoadedItem.current = actionItem
    setDetailPayload(null)
    setDetailError('')
    setDetailLoading(true)

    const loadDetails = async (): Promise<void> => {
      if (actionItem.provider === 'github') {
        const target = requireGitHubTaskTarget(actionItem.source)
        const params = {
          repo: `id:${actionItem.source.repoId}`,
          number: target.number,
          type: target.type
        }
        const reply = await withGitHubTargetOperation({
          client,
          params,
          ownerRepo: target.repository,
          read: true,
          canonical,
          send: (selected, exact, options) =>
            githubItemDetailRead.request(selected, { ...params, ...exact }, options)
        })
        const details = githubItemDetailRead.interpret(reply)
        if (!details?.item || !matchesGitHubWorkItemTarget(details.item, target)) {
          throw new GitHubWorkItemTargetError(target)
        }
        if (!stale) {
          setDetailPayload({
            provider: 'github',
            targetKey: githubTaskKey(actionItem.source),
            body: details.body ?? '',
            bodyUnavailable: details.bodyUnavailable,
            comments: details.comments ?? [],
            commentsLoaded: details.commentsLoaded,
            labels: details.item?.labels ?? actionItem.source.labels,
            assignees: details.assignees ?? [],
            reviewDecision: details.item?.reviewDecision ?? actionItem.source.reviewDecision,
            reviewRequests: details.item?.reviewRequests ?? actionItem.source.reviewRequests ?? [],
            latestReviews: details.item?.latestReviews ?? actionItem.source.latestReviews ?? [],
            headSha: details.headSha,
            baseSha: details.baseSha,
            pullRequestId: details.pullRequestId,
            checks: details.checks ?? [],
            files: details.files ?? []
          })
          const read = details.item
          const refreshed = (task: Extract<TaskItem, { provider: 'github' }>) => {
            const source = withFieldsRead(task.source, read)
            return source === task.source
              ? task
              : createGitHubTask({ id: source.repoId, displayName: source.repoName }, source)
          }
          hydrateActionItem((current) =>
            sameGitHubTask(current, actionItem) ? refreshed(current) : current
          )
          setItems((rows) =>
            updateRows(rows, (row) => (sameGitHubTask(row, actionItem) ? refreshed(row) : row))
          )
        }
        return
      }

      if (actionItem.provider === 'gitlab') {
        const reply = await gitlabItemDetailRead.request(
          client,
          {
            repo: `id:${actionItem.source.repoId}`,
            iid: actionItem.source.number,
            type: actionItem.source.type,
            projectRef: actionItem.source.projectRef,
            // A lost comment settles on any later read (refresh, Retry, reopen); desktop reads never ask.
            markViewerComments: true,
            ...(wakeWslDistro ? { wakeWslDistro: true } : {})
          },
          { timeoutMs: 30_000 }
        )
        const details = gitlabItemDetailRead.interpret(reply)
        if (!details) {
          throw new Error(translate('tasks.itemDetail.notFound', 'Details not found'))
        }
        if (!stale) {
          setDetailPayload({
            provider: 'gitlab',
            body: details.body ?? '',
            comments: details.comments ?? [],
            labels: details.item?.labels ?? actionItem.source.labels,
            assignees: details.assignees ?? [],
            ...(details.headSha ? { headSha: details.headSha } : {}),
            pipelineJobs: details.pipelineJobs ?? []
          })
          const checksSummary = buildGitLabCheckSummary(
            details.pipelineJobs ?? [],
            details.pipeline
          )
          const reviewDecision: Exclude<HostedReviewDecision, null> | undefined =
            details.approvalState?.approvalsRequired && details.approvalState.approvalsLeft === 0
              ? 'approved'
              : details.approvalState?.approvalsLeft && details.approvalState.approvalsLeft > 0
                ? 'review_required'
                : undefined
          const hydratedStatus = {
            ...(reviewDecision !== undefined ? { reviewDecision } : {}),
            ...(details.reviewers !== undefined ? { reviewerCount: details.reviewers.length } : {})
          }
          const refreshed = (task: Extract<TaskItem, { provider: 'gitlab' }>) => {
            const source = withFieldsRead(task.source, details.item ?? {})
            return source === task.source &&
              gitLabHydrationUnchanged(source, checksSummary, hydratedStatus)
              ? task
              : createGitLabTask(
                  { id: source.repoId, displayName: source.repoName },
                  { ...source, checksSummary, ...hydratedStatus }
                )
          }
          hydrateActionItem((current) =>
            current?.provider === 'gitlab' && current.source.id === actionItem.source.id
              ? refreshed(current)
              : current
          )
          setItems((rows) =>
            updateRows(rows, (row) =>
              row.provider === 'gitlab' && row.source.id === actionItem.source.id
                ? refreshed(row)
                : row
            )
          )
        }
        return
      }

      if (actionItem.provider === 'jira') {
        const { issue, comments, commentsLoaded } = await fetchJiraIssueDetail(client, {
          key: actionItem.source.key,
          siteId: actionItem.source.siteId
        })
        if (!stale) {
          setDetailPayload({
            provider: 'jira',
            description: issue.description ?? '',
            comments,
            commentsLoaded,
            labels: issue.labels ?? [],
            assignee: issue.assignee?.displayName,
            projectName: issue.project.name || issue.project.key,
            issueTypeName: issue.issueType.name,
            priorityName: issue.priority?.name
          })
          hydrateActionItem((current) => {
            if (
              current?.provider !== 'jira' ||
              current.source.key !== issue.key ||
              current.source.siteId !== issue.siteId
            ) {
              return current
            }
            const alreadyHydrated =
              current.title === issue.title &&
              current.status === issue.status.name &&
              current.source.description === issue.description &&
              (current.source.labels ?? []).length === (issue.labels ?? []).length &&
              current.source.assignee?.accountId === issue.assignee?.accountId
            return alreadyHydrated ? current : createJiraTask(issue)
          })
          setItems((rows) =>
            updateRows(rows, (row) =>
              row.provider === 'jira' &&
              row.source.key === issue.key &&
              row.source.siteId === issue.siteId &&
              row.updatedAt !== issue.updatedAt
                ? createJiraTask(issue)
                : row
            )
          )
        }
        return
      }

      // Interpret after Promise.all to preserve fail-fast transport and issue-before-comment policy precedence.
      const [issueReply, commentsReply] = await Promise.all([
        linearIssueRead.request(
          client,
          {
            id: actionItem.source.id,
            workspaceId: actionItem.source.workspaceId
          },
          { timeoutMs: 30_000 }
        ),
        linearIssueCommentsRead.request(
          client,
          {
            issueId: actionItem.source.id,
            workspaceId: actionItem.source.workspaceId
          },
          { timeoutMs: 30_000 }
        )
      ])
      const issue = linearIssueRead.interpret(issueReply)
      const accepted = linearIssueCommentsRead.interpret(commentsReply)
      const comments = accepted.accepted ? (accepted.value ?? []) : []
      if (!issue) {
        throw new Error(translate('tasks.itemDetail.notFound', 'Details not found'))
      }
      if (!stale) {
        setDetailPayload({
          provider: 'linear',
          description: issue.description ?? '',
          comments,
          ...(accepted.accepted ? {} : { commentsLoaded: false }),
          labels: issue.labels ?? [],
          assignee: issue.assignee?.displayName,
          project: issue.project,
          children: issue.subIssues ?? []
        })
        hydrateActionItem((current) => {
          if (current?.provider !== 'linear' || current.source.id !== issue.id) {
            return current
          }
          const currentChildren = current.source.subIssues ?? []
          const nextChildren = issue.subIssues ?? []
          const alreadyHydrated =
            current.title === issue.title &&
            current.status === issue.state.name &&
            current.updatedAt === issue.updatedAt &&
            current.source.project?.id === issue.project?.id &&
            currentChildren.length === nextChildren.length &&
            currentChildren.every((child, index) => child.id === nextChildren[index]?.id)
          return alreadyHydrated ? current : createLinearTask(issue)
        })
        setItems((rows) =>
          updateRows(rows, (row) =>
            row.provider === 'linear' &&
            row.source.id === issue.id &&
            row.updatedAt !== issue.updatedAt
              ? createLinearTask(issue)
              : row
          )
        )
      }
    }

    void loadDetails()
      .catch((err) => {
        if (!stale) {
          setDetailError(
            err instanceof Error
              ? err.message
              : translate('tasks.itemDetail.loadFailed', 'Failed to load details')
          )
        }
      })
      .finally(() => {
        if (!stale) {
          setDetailLoading(false)
        }
      })

    return () => {
      stale = true
    }
  }, [actionItem, client, detailRefreshSeq, tasksSupported])
  return model
}
