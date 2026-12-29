import { translate } from '../../i18n/mobile-i18n'
import { triggerError } from '../../platform/haptics/haptics'
import { withGitHubTargetOperation } from '../../source-control/review/github-operations/github-work-item-operation'
import { githubTaskKey, sameGitHubTask, requireGitHubTaskTarget } from './github-task-identity'
import type { ItemDetailMetadataEffectsModel } from './use-mobile-tasks-item-detail-metadata-effects'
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
    ItemDetailMetadataEffectsModel,
    | 'claimPublication'
    | 'client'
    | 'detailPayload'
    | 'isOtherItemOpen'
    | 'captureTaskListRefresh'
    | 'tryBeginMutation'
    | 'setActionItem'
    | 'setDetailPayload'
    | 'setError'
    | 'setItemAddAssigneesDraft'
    | 'setItemAddLabelsDraft'
    | 'setItemRemoveAssigneesDraft'
    | 'setItemRemoveLabelsDraft'
    | 'setItems'
  >
>(model: Model) {
  const {
    claimPublication,
    client,
    detailPayload,
    isOtherItemOpen,
    captureTaskListRefresh,
    tryBeginMutation,
    setActionItem,
    setDetailPayload,
    setError,
    setItemAddAssigneesDraft,
    setItemAddLabelsDraft,
    setItemRemoveAssigneesDraft,
    setItemRemoveLabelsDraft,
    setItems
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
      setError('')
      const nextState = item.source.state === 'closed' ? 'open' : 'closed'
      const isCurrent = claimPublication(item)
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
        if (!isCurrent()) {
          return
        }
        setActionItem((current) => (sameGitHubTask(current, item) ? null : current))
      } catch (err) {
        if (!isCurrent()) {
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
    [claimPublication, client, captureTaskListRefresh, tryBeginMutation]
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
      setError('')
      const nextState = item.source.state === 'closed' ? 'opened' : 'closed'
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
        if (!isOtherItemOpen(item)) {
          setActionItem(null)
        }
        refreshList(item)
      } catch (err) {
        if (!isOtherItemOpen(item)) {
          triggerError()
          setError(
            err instanceof Error
              ? err.message
              : translate(
                  'tasks.itemActions.updateGitLabItemFailed',
                  'Failed to update GitLab item'
                ),
            item
          )
        }
      } finally {
        finish()
      }
    },
    [client, captureTaskListRefresh, isOtherItemOpen, tryBeginMutation]
  )

  const updateGitHubIssueMetadata = useCallback(
    async (
      item: Extract<TaskItem, { provider: 'github' }>,
      updates: {
        title?: string
        body?: string
        addLabels?: string[]
        removeLabels?: string[]
        addAssignees?: string[]
        removeAssignees?: string[]
      }
    ): Promise<void> => {
      if (!client) {
        return
      }
      const finish = tryBeginMutation()
      if (!finish) {
        return
      }
      const refreshList = captureTaskListRefresh()
      setError('')
      const isCurrent = claimPublication(item)
      try {
        const target = requireGitHubTaskTarget(item.source)
        const params = { repo: `id:${item.source.repoId}`, number: item.source.number, updates }
        const reply = await withGitHubTargetOperation({
          client,
          params,
          ownerRepo: target.repository,
          issueTarget: target,
          send: (selected, exact, options) =>
            githubIssueUpdate.request(selected, { ...params, ...exact }, options)
        })
        const result = githubIssueUpdate.interpret(reply)
        if (result.ok === false) {
          throw new Error(
            result.error ??
              translate(
                'tasks.itemActions.updateGitHubIssueFailed',
                'Failed to update GitHub issue'
              )
          )
        }

        refreshList(undefined, 'github', item)
        if (!isCurrent()) {
          return
        }
        const nextLabels = [
          ...new Set([
            ...(detailPayload?.provider === 'github'
              ? detailPayload.labels.filter(
                  (label) => !(updates.removeLabels ?? []).includes(label)
                )
              : item.source.labels.filter(
                  (label) => !(updates.removeLabels ?? []).includes(label)
                )),
            ...(updates.addLabels ?? [])
          ])
        ]
        const nextAssignees =
          detailPayload?.provider === 'github'
            ? [
                ...new Set([
                  ...detailPayload.assignees.filter(
                    (login) => !(updates.removeAssignees ?? []).includes(login)
                  ),
                  ...(updates.addAssignees ?? [])
                ])
              ]
            : undefined
        const nextTitle = updates.title?.trim()
        setActionItem((current) =>
          sameGitHubTask(current, item)
            ? {
                ...current,
                ...(nextTitle ? { title: nextTitle } : {}),
                source: {
                  ...current.source,
                  ...(nextTitle ? { title: nextTitle } : {}),
                  labels: nextLabels
                }
              }
            : current
        )
        setItems((current) =>
          current.map((candidate) =>
            sameGitHubTask(candidate, item)
              ? {
                  ...candidate,
                  ...(nextTitle ? { title: nextTitle } : {}),
                  source: {
                    ...candidate.source,
                    ...(nextTitle ? { title: nextTitle } : {}),
                    labels: nextLabels
                  }
                }
              : candidate
          )
        )
        setDetailPayload((current) =>
          current?.provider === 'github' && current.targetKey === githubTaskKey(item.source)
            ? {
                ...current,
                labels: nextLabels,
                ...(updates.body !== undefined ? { body: updates.body } : {}),
                ...(nextAssignees ? { assignees: nextAssignees } : {})
              }
            : current
        )
        setItemAddLabelsDraft('')
        setItemRemoveLabelsDraft('')
        setItemAddAssigneesDraft('')
        setItemRemoveAssigneesDraft('')
      } catch (err) {
        if (!isCurrent()) {
          return
        }
        triggerError()
        setError(
          err instanceof Error
            ? err.message
            : translate(
                'tasks.itemActions.updateGitHubIssueFailed',
                'Failed to update GitHub issue'
              ),
          item
        )
      } finally {
        finish()
      }
    },
    [claimPublication, client, detailPayload, captureTaskListRefresh, tryBeginMutation]
  )
  return { ...model, toggleGitHubStatus, toggleGitLabStatus, updateGitHubIssueMetadata }
}

export type GitlabGithubStatusActionsModel = ItemDetailMetadataEffectsModel &
  ReturnType<typeof useMobileTasksGitlabGithubStatusActions>
