import { translate } from '../../i18n/mobile-i18n'
import { withGitHubTargetOperation } from '../../source-control/review/github-operations/github-work-item-operation'
import { githubTaskKey, requireGitHubTaskTarget, sameGitHubTask } from './github-task-identity'
import {
  matchesGitHubWorkItemTarget,
  GitHubWorkItemTargetError
} from '../../../../src/shared/github/work-items/work-item-target'
import type { ItemDetailMetadataEffectsModel } from './use-mobile-tasks-item-detail-metadata-effects'
import { fetchJiraIssueDetail } from '../providers/jira/mobile-jira-task-source'
import { createJiraTask, createLinearTask } from './mobile-tasks-item-mapping'
import {
  isOlderRead,
  matchesGitLabDetail,
  refreshedGitHubRow,
  refreshedGitHubTask,
  refreshedGitLabTask,
  updateRows
} from './refreshed-hosted-task'
import type { HostedReviewDecision } from '../../../../src/shared/source-control/hosted-review/hosted-review-contracts'
import { buildGitHubCheckSummary } from '../hosted-review/github-check-summary'
import { buildGitLabCheckSummary } from '../hosted-review/gitlab-check-summary'
import { useEffect, useRef } from 'react'
import type { ActionableTaskItem, TaskItem } from '../mobile-tasks-project-workspace-types'
import { taskItemStateBucket } from '../task-list/task-stream-state-match'

import {
  githubItemDetailRead,
  gitlabItemDetailRead,
  linearIssueCommentsRead,
  linearIssueRead
} from './mobile-task-item-detail-operations'

export type ItemDetailLoadingInput = Pick<
  ItemDetailMetadataEffectsModel,
  | 'actionItem'
  | 'invalidateTaskStreams'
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

function hydrateHostedTask(
  model: ItemDetailLoadingInput,
  update: (task: ActionableTaskItem) => ActionableTaskItem
) {
  const shown = model.actionItem
  if (!shown) {
    return
  }
  const next = update(shown)
  // Drop a merged or closed item from its old list before changing the state used to match it.
  if (taskItemStateBucket(shown) !== taskItemStateBucket(next)) {
    model.invalidateTaskStreams({ removed: shown })
  }
  model.hydrateActionItem((current) => (current === shown ? next : current))
}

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
    const previous = lastLoadedItem.current
    const wakeWslDistro = canonical || previous !== actionItem
    const afterEdit = !canonical && previous?.key === actionItem.key && previous !== actionItem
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
            imageUrls: details.bodyImageUrls,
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
          const listedChecks = details.checks?.length
            ? buildGitHubCheckSummary(details.checks)
            : undefined
          const read = { ...details.item, listedChecks }
          hydrateHostedTask(model, (current) =>
            sameGitHubTask(current, actionItem) ? refreshedGitHubTask(current, read) : current
          )
          setItems((rows) =>
            updateRows(rows, (row) =>
              sameGitHubTask(row, actionItem) ? refreshedGitHubRow(row, read) : row
            )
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
        if (!details || !matchesGitLabDetail(actionItem.source, details.item)) {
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
          const refreshed = (task: Extract<TaskItem, { provider: 'gitlab' }>) =>
            refreshedGitLabTask(task, details.item ?? {}, checksSummary, hydratedStatus)
          // Two GitLab servers can give the same id to different merge requests.
          const isSame = ({ source }: Extract<TaskItem, { provider: 'gitlab' }>) =>
            source.id === actionItem.source.id && source.url === actionItem.source.url
          hydrateHostedTask(model, (current) =>
            current.provider === 'gitlab' && isSame(current) ? refreshed(current) : current
          )
          setItems((rows) =>
            updateRows(rows, (row) =>
              row.provider === 'gitlab' && isSame(row) ? refreshed(row) : row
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
              row.updatedAt !== issue.updatedAt &&
              !isOlderRead(issue.updatedAt, row.updatedAt)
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
      const workspaceId = actionItem.source.workspaceId ?? issue?.workspaceId
      const isSame = (source: Pick<typeof actionItem.source, 'id' | 'workspaceId'>) =>
        source.id === actionItem.source.id &&
        (!workspaceId || !source.workspaceId || source.workspaceId === workspaceId)
      if (!issue || !isSame(issue)) {
        throw new Error(translate('tasks.itemDetail.notFound', 'Details not found'))
      }
      if (!stale) {
        setDetailPayload({
          provider: 'linear',
          description: issue.description ?? '',
          imageUrls: issue.descriptionImageUrls,
          comments,
          ...(accepted.accepted ? {} : { commentsLoaded: false }),
          labels: issue.labels ?? [],
          assignee: issue.assignee?.displayName,
          project: issue.project,
          children: issue.subIssues ?? []
        })
        const refreshed = (task: Extract<TaskItem, { provider: 'linear' }>) => {
          if (!isSame(task.source) || isOlderRead(issue.updatedAt, task.updatedAt)) {
            return task
          }
          // The reload following a successful status edit can still see the old status.
          const state =
            afterEdit &&
            (issue.state.name === actionItem.statusBeforeEdit ||
              Date.parse(issue.updatedAt) <= Date.parse(actionItem.updatedAt))
              ? actionItem.source.state
              : issue.state
          const children = task.source.subIssues ?? []
          const nextChildren = issue.subIssues ?? []
          if (
            task.title === issue.title &&
            (!state.name || task.status === state.name) &&
            task.updatedAt === issue.updatedAt &&
            task.source.project?.id === issue.project?.id &&
            children.length === nextChildren.length &&
            children.every((child, index) => child.id === nextChildren[index]?.id)
          ) {
            return task
          }
          return createLinearTask({
            ...issue,
            workspaceId: workspaceId ?? task.source.workspaceId,
            state: state.name ? state : task.source.state,
            team: issue.team.id ? issue.team : task.source.team,
            createdAt: issue.createdAt ?? task.source.createdAt
          })
        }
        hydrateActionItem((current) =>
          current?.provider === 'linear' ? refreshed(current) : current
        )
        setItems((rows) =>
          updateRows(rows, (row) => (row.provider === 'linear' ? refreshed(row) : row))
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
