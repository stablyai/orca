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
  refreshedGitHubRow,
  refreshedGitHubTask,
  refreshedGitLabTask,
  updateRows
} from './refreshed-hosted-task'
import type { HostedReviewDecision } from '../../../../src/shared/source-control/hosted-review/hosted-review-contracts'
import { buildGitHubCheckSummary } from '../hosted-review/github-check-summary'
import { buildGitLabCheckSummary } from '../hosted-review/gitlab-check-summary'
import { useEffect, useRef } from 'react'
import type { TaskItem } from '../mobile-tasks-project-workspace-types'

import {
  githubItemDetailRead,
  gitlabItemDetailRead,
  linearIssueCommentsRead,
  linearIssueRead
} from './mobile-task-item-detail-operations'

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
          hydrateActionItem((current) =>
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
          const refreshed = (task: Extract<TaskItem, { provider: 'gitlab' }>) =>
            refreshedGitLabTask(task, details.item ?? {}, checksSummary, hydratedStatus)
          // Two GitLab servers can give the same id to different merge requests.
          const isSame = ({ source }: Extract<TaskItem, { provider: 'gitlab' }>) =>
            source.id === actionItem.source.id && source.url === actionItem.source.url
          hydrateActionItem((current) =>
            current?.provider === 'gitlab' && isSame(current) ? refreshed(current) : current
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
      if (!issue) {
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
        // Hosts leave createdAt, which orders the list, out of this read; a partial one has no state name or team.
        const refreshed = (task: Extract<TaskItem, { provider: 'linear' }>) =>
          createLinearTask({
            ...issue,
            state: issue.state.name ? issue.state : task.source.state,
            team: issue.team.id ? issue.team : task.source.team,
            createdAt: issue.createdAt ?? task.source.createdAt
          })
        hydrateActionItem((current) => {
          if (current?.provider !== 'linear' || current.source.id !== issue.id) {
            return current
          }
          const currentChildren = current.source.subIssues ?? []
          const nextChildren = issue.subIssues ?? []
          const alreadyHydrated =
            current.title === issue.title &&
            (!issue.state.name || current.status === issue.state.name) &&
            current.updatedAt === issue.updatedAt &&
            current.source.project?.id === issue.project?.id &&
            currentChildren.length === nextChildren.length &&
            currentChildren.every((child, index) => child.id === nextChildren[index]?.id)
          return alreadyHydrated ? current : refreshed(current)
        })
        setItems((rows) =>
          updateRows(rows, (row) =>
            row.provider === 'linear' &&
            row.source.id === issue.id &&
            (row.updatedAt !== issue.updatedAt ||
              (issue.state.name !== '' && row.status !== issue.state.name)) &&
            !isOlderRead(issue.updatedAt, row.updatedAt)
              ? refreshed(row)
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
