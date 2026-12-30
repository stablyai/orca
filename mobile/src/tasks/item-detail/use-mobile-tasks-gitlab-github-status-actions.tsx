import { translate } from '../../i18n/mobile-i18n'
import { triggerError } from '../../platform/haptics/haptics'
import { withGitHubTargetOperation } from '../../source-control/review/github-operations/github-work-item-operation'
import { requireGitHubTaskTarget } from './github-task-identity'
import type { ListAndDetailEffectsModel } from '../task-list/use-mobile-tasks-list-and-detail-effects'
import { useCallback } from 'react'
import type { TaskItem } from '../mobile-tasks-project-workspace-types'
import {
  githubIssueUpdate,
  githubPullRequestStateUpdate,
  gitlabIssueUpdate,
  gitlabMergeRequestStateUpdate
} from './mobile-task-item-state-operations'

export function useMobileTasksGitlabGithubStatusActions<
  Model extends Pick<
    ListAndDetailEffectsModel,
    | 'claimItemResult'
    | 'client'
    | 'captureTaskListRefresh'
    | 'tryBeginMutation'
    | 'setError'
    | 'clearErrors'
  >
>(model: Model) {
  const {
    claimItemResult,
    client,
    captureTaskListRefresh,
    tryBeginMutation,
    setError,
    clearErrors
  } = model
  const toggleGitHubStatus = useCallback(
    async (item: Extract<TaskItem, { provider: 'github' }>): Promise<void> => {
      if (!client || item.source.state === 'merged') {
        return
      }
      const finish = tryBeginMutation()
      if (!finish) {
        return
      }
      const refreshList = captureTaskListRefresh()
      clearErrors(item)
      const nextState = item.source.state === 'closed' ? 'open' : 'closed'
      const result = claimItemResult(item)
      try {
        const target = requireGitHubTaskTarget(item.source)
        const updated =
          item.source.type === 'issue'
            ? githubIssueUpdate.interpret(
                await withGitHubTargetOperation({
                  client,
                  params: { repo: `id:${item.source.repoId}` },
                  ownerRepo: target.repository,
                  issueTarget: target,
                  send: (selected, exact, options) =>
                    githubIssueUpdate.request(
                      selected,
                      {
                        repo: `id:${item.source.repoId}`,
                        number: item.source.number,
                        updates: { state: nextState },
                        ...exact
                      },
                      options
                    )
                })
              )
            : githubPullRequestStateUpdate.interpret(
                await githubPullRequestStateUpdate.request(client, {
                  repo: `id:${item.source.repoId}`,
                  prNumber: item.source.number,
                  prRepo: target.repository,
                  updates: { state: nextState }
                })
              )
        if (updated.ok === false) {
          throw new Error(
            updated.error ??
              translate(
                'tasks.projectBoard.updateGitHubStatusFailed',
                'Failed to update GitHub status'
              )
          )
        }
        refreshList(item)
        result.publishSuccess(nextState)
      } catch (err) {
        if (!result.isSameHost()) {
          return
        }
        triggerError()
        setError(
          err instanceof Error
            ? err.message
            : translate('tasks.projectBoard.updateStatusFailed', 'Failed to update status'),
          item
        )
      } finally {
        finish()
      }
    },
    [claimItemResult, client, captureTaskListRefresh, tryBeginMutation]
  )
  const toggleGitLabStatus = useCallback(
    async (item: Extract<TaskItem, { provider: 'gitlab' }>): Promise<void> => {
      if (!client || item.source.state === 'merged') {
        return
      }
      const finish = tryBeginMutation()
      if (!finish) {
        return
      }
      const refreshList = captureTaskListRefresh()
      clearErrors(item)
      const nextState = item.source.state === 'closed' ? 'opened' : 'closed'
      const result = claimItemResult(item)
      try {
        const updated =
          item.source.type === 'issue'
            ? gitlabIssueUpdate.interpret(
                await gitlabIssueUpdate.request(client, {
                  repo: `id:${item.source.repoId}`,
                  number: item.source.number,
                  updates: { state: nextState },
                  projectRef: item.source.projectRef
                })
              )
            : gitlabMergeRequestStateUpdate.interpret(
                await gitlabMergeRequestStateUpdate.request(client, {
                  repo: `id:${item.source.repoId}`,
                  iid: item.source.number,
                  state: nextState,
                  projectRef: item.source.projectRef
                })
              )
        if (updated.ok === false) {
          throw new Error(
            updated.error ??
              translate('tasks.itemActions.updateGitLabItemFailed', 'Failed to update GitLab item')
          )
        }
        result.publishSuccess(nextState === 'opened' ? 'open' : 'closed')
        refreshList(item)
      } catch (err) {
        if (!result.isSameHost()) {
          return
        }
        triggerError()
        setError(
          err instanceof Error
            ? err.message
            : translate('tasks.itemActions.updateGitLabItemFailed', 'Failed to update GitLab item'),
          item
        )
      } finally {
        finish()
      }
    },
    [claimItemResult, client, captureTaskListRefresh, tryBeginMutation]
  )

  return { ...model, toggleGitHubStatus, toggleGitLabStatus }
}

export type GitlabGithubStatusActionsModel = ListAndDetailEffectsModel &
  ReturnType<typeof useMobileTasksGitlabGithubStatusActions>
