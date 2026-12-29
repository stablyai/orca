import { translate } from '../../i18n/mobile-i18n'
import { triggerError } from '../../platform/haptics/haptics'
import { githubTaskKey, sameGitHubTask, requireGitHubTaskTarget } from './github-task-identity'
import type { GitlabGithubStatusActionsModel } from './use-mobile-tasks-gitlab-github-status-actions'
import { useCallback, type Dispatch, type SetStateAction } from 'react'
import type { TaskItem } from '../mobile-tasks-project-workspace-types'
import {
  githubPullRequestUpdate,
  gitlabIssueUpdate,
  gitlabMergeRequestUpdate
} from './mobile-task-item-state-operations'
import { splitCommaList } from './mobile-tasks-reviewer-linear'

export type useMobileTasksHostedMetadataActionsInput = Pick<
  GitlabGithubStatusActionsModel,
  | 'claimPublication'
  | 'actionItem'
  | 'detailPayload'
  | 'client'
  | 'claimItemResult'
  | 'captureTaskListRefresh'
  | 'mutatingStatus'
  | 'setActionItem'
  | 'setDetailPayload'
  | 'setError'
  | 'clearErrors'
  | 'setItemAddAssigneesDraft'
  | 'setItemAddLabelsDraft'
  | 'setItemRemoveAssigneesDraft'
  | 'setItemRemoveLabelsDraft'
  | 'setItems'
  | 'tryBeginMutation'
>

export function useMobileTasksHostedMetadataActions<
  Model extends useMobileTasksHostedMetadataActionsInput
>(model: Model) {
  const {
    claimPublication,
    client,
    detailPayload,
    claimItemResult,
    captureTaskListRefresh,
    tryBeginMutation,
    setActionItem,
    setDetailPayload,
    setError,
    clearErrors,
    setItemAddAssigneesDraft,
    setItemAddLabelsDraft,
    setItemRemoveAssigneesDraft,
    setItemRemoveLabelsDraft,
    setItems
  } = model
  const updateGitHubPullRequestMetadata = useCallback(
    async (
      item: Extract<TaskItem, { provider: 'github' }>,
      updates: { title?: string; body?: string }
    ): Promise<void> => {
      if (!client || item.source.type !== 'pr') {
        return
      }
      const nextTitle = updates.title?.trim()
      if (updates.title !== undefined && !nextTitle) {
        return
      }
      const finish = tryBeginMutation()
      if (!finish) {
        return
      }
      const refreshList = captureTaskListRefresh()
      clearErrors(item)
      const isCurrent = claimPublication(item)
      try {
        const reply = await githubPullRequestUpdate.request(
          client,
          {
            repo: `id:${item.source.repoId}`,
            prNumber: item.source.number,
            prRepo: requireGitHubTaskTarget(item.source).repository,
            updates: {
              ...(nextTitle !== undefined ? { title: nextTitle } : {}),
              ...(updates.body !== undefined ? { body: updates.body } : {})
            }
          },
          { timeoutMs: 30_000 }
        )
        const result = githubPullRequestUpdate.interpret(reply)
        if (result.ok === false) {
          throw new Error(
            result.error ??
              translate(
                'tasks.itemActions.updateGitHubPullRequestFailed',
                'Failed to update GitHub pull request'
              )
          )
        }
        refreshList(undefined, 'github', item)
        if (!isCurrent()) {
          return
        }
        if (nextTitle !== undefined) {
          setActionItem((current) =>
            sameGitHubTask(current, item)
              ? {
                  ...current,
                  title: nextTitle,
                  source: { ...current.source, title: nextTitle }
                }
              : current
          )
          setItems((current) =>
            current.map((candidate) =>
              sameGitHubTask(candidate, item)
                ? {
                    ...candidate,
                    title: nextTitle,
                    source: { ...candidate.source, title: nextTitle }
                  }
                : candidate
            )
          )
        }
        if (updates.body !== undefined) {
          setDetailPayload((current) =>
            current?.provider === 'github' && current.targetKey === githubTaskKey(item.source)
              ? { ...current, body: updates.body ?? '' }
              : current
          )
        }
      } catch (err) {
        if (!isCurrent()) {
          return
        }
        triggerError()
        setError(
          err instanceof Error
            ? err.message
            : translate(
                'tasks.itemActions.updateGitHubPullRequestFailed',
                'Failed to update GitHub pull request'
              ),
          item
        )
      } finally {
        finish()
      }
    },
    [claimPublication, client, captureTaskListRefresh, tryBeginMutation]
  )

  const updateGitLabIssueMetadata = useCallback(
    async (
      item: Extract<TaskItem, { provider: 'gitlab' }>,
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
      const isCurrent = claimPublication(item)
      const result = claimItemResult(item)
      clearErrors(item)
      try {
        const updated =
          item.source.type === 'issue'
            ? gitlabIssueUpdate.interpret(
                await gitlabIssueUpdate.request(
                  client,
                  {
                    repo: `id:${item.source.repoId}`,
                    number: item.source.number,
                    updates,
                    projectRef: item.source.projectRef
                  },
                  { timeoutMs: 30_000 }
                )
              )
            : gitlabMergeRequestUpdate.interpret(
                await gitlabMergeRequestUpdate.request(
                  client,
                  {
                    repo: `id:${item.source.repoId}`,
                    iid: item.source.number,
                    projectRef: item.source.projectRef,
                    updates: {
                      title: updates.title,
                      body: updates.body,
                      addLabels: updates.addLabels,
                      removeLabels: updates.removeLabels
                    }
                  },
                  { timeoutMs: 30_000 }
                )
              )
        if (updated.ok === false) {
          throw new Error(
            updated.error ??
              translate('tasks.itemActions.updateGitLabItemFailed', 'Failed to update GitLab item')
          )
        }
        const nextLabels = [
          ...new Set([
            ...(detailPayload?.provider === 'gitlab'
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
          detailPayload?.provider === 'gitlab'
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
          current?.provider === 'gitlab' && current.source.id === item.source.id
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
            candidate.provider === 'gitlab' && candidate.source.id === item.source.id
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
        refreshList(undefined, 'gitlab')
        if (!isCurrent()) {
          return
        }
        setDetailPayload((current) =>
          current?.provider === 'gitlab'
            ? {
                ...current,
                labels: nextLabels,
                ...(updates.body !== undefined ? { body: updates.body } : {}),
                ...(nextAssignees ? { assignees: nextAssignees } : {})
              }
            : current
        )
        clearSentDraft(setItemAddLabelsDraft, updates.addLabels)
        clearSentDraft(setItemRemoveLabelsDraft, updates.removeLabels)
        if (item.source.type === 'issue') {
          clearSentDraft(setItemAddAssigneesDraft, updates.addAssignees)
          clearSentDraft(setItemRemoveAssigneesDraft, updates.removeAssignees)
        }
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
    [
      claimItemResult,
      claimPublication,
      client,
      detailPayload,
      captureTaskListRefresh,
      tryBeginMutation
    ]
  )
  return { ...model, updateGitHubPullRequestMetadata, updateGitLabIssueMetadata }
}

// Keeps text typed while the request was in flight.
function clearSentDraft(setDraft: Dispatch<SetStateAction<string>>, sent: string[] | undefined) {
  if (!sent) {
    return
  }
  setDraft((current) => {
    const draft = splitCommaList(current)
    return draft.length === sent.length && draft.every((entry, index) => entry === sent[index])
      ? ''
      : current
  })
}

export type HostedMetadataActionsModel = GitlabGithubStatusActionsModel &
  ReturnType<typeof useMobileTasksHostedMetadataActions>
