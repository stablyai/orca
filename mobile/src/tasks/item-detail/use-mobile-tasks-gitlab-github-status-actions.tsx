import { translate } from '../../i18n/mobile-i18n'
import { triggerError, triggerSuccess } from '../../platform/haptics/haptics'
import { useTransientToast } from '../../components/feedback/TransientToast'
import { withGitHubTargetOperation } from '../../source-control/review/github-operations/github-work-item-operation'
import { requireGitHubTaskTarget, taskItemResultKey } from './github-task-identity'
import { taskReference } from '../task-list/task-row-lines'
import type { ListAndDetailEffectsModel } from '../task-list/use-mobile-tasks-list-and-detail-effects'
import { useCallback, useEffect, useState } from 'react'
import type { HostedTaskItem } from '../mobile-tasks-project-workspace-types'
import { withHostedItemState } from './mobile-tasks-item-mapping'
import {
  githubIssueUpdate,
  githubPullRequestStateUpdate,
  gitlabIssueUpdate,
  gitlabMergeRequestStateUpdate
} from './mobile-task-item-state-operations'
import { writeGiteaState } from '../providers/gitea/mobile-gitea-item-writes'

type StatusActionsInput = Pick<
  ListAndDetailEffectsModel,
  | 'actionItem'
  | 'claimItemResult'
  | 'client'
  | 'captureTaskListRefresh'
  | 'hydrateActionItem'
  | 'mutatingStatus'
  | 'savingItems'
  | 'tryBeginMutation'
  | 'setError'
  | 'clearErrors'
>

async function writeHostedState(
  client: NonNullable<StatusActionsInput['client']>,
  item: HostedTaskItem,
  closing: boolean
) {
  if (item.provider === 'gitea') {
    await writeGiteaState(client, item, closing ? 'closed' : 'open')
    return { ok: true, error: undefined }
  }
  const { number } = item.source
  const repo = `id:${item.source.repoId}`
  if (item.provider === 'gitlab') {
    const state = closing ? 'closed' : 'opened'
    const { projectRef } = item.source
    return item.source.type === 'issue'
      ? gitlabIssueUpdate.interpret(
          await gitlabIssueUpdate.request(client, { repo, number, updates: { state }, projectRef })
        )
      : gitlabMergeRequestStateUpdate.interpret(
          await gitlabMergeRequestStateUpdate.request(client, {
            repo,
            iid: number,
            state,
            projectRef
          })
        )
  }
  const updates = { state: closing ? ('closed' as const) : ('open' as const) }
  const target = requireGitHubTaskTarget(item.source)
  return item.source.type === 'issue'
    ? githubIssueUpdate.interpret(
        await withGitHubTargetOperation({
          client,
          params: { repo },
          ownerRepo: target.repository,
          issueTarget: target,
          send: (selected, exact, options) =>
            githubIssueUpdate.request(selected, { repo, number, updates, ...exact }, options)
        })
      )
    : githubPullRequestStateUpdate.interpret(
        await githubPullRequestStateUpdate.request(client, {
          repo,
          prNumber: number,
          prRepo: target.repository,
          updates
        })
      )
}

export function useMobileTasksGitlabGithubStatusActions<Model extends StatusActionsInput>(
  model: Model
) {
  const {
    actionItem,
    claimItemResult,
    client,
    captureTaskListRefresh,
    hydrateActionItem,
    mutatingStatus,
    savingItems,
    tryBeginMutation,
    setError,
    clearErrors
  } = model
  const itemToast = useTransientToast()
  const { showActionToast } = itemToast
  const [undoing, setUndoing] = useState<HostedTaskItem | null>(null)
  /** Closes or reopens it: the page says so at once, and is put back if the computer refuses. */
  const toggleHostedState = useCallback(
    async (item: HostedTaskItem): Promise<void> => {
      if (!client || item.source.state === 'merged') {
        return
      }
      const finish = tryBeginMutation()
      if (!finish) {
        return
      }
      const refreshList = captureTaskListRefresh()
      clearErrors(item)
      const closing = item.source.state !== 'closed'
      const nextState = closing ? 'closed' : 'open'
      const changed = withHostedItemState(item, nextState)
      const result = claimItemResult(item)
      const key = taskItemResultKey(item)
      const show = (shown: HostedTaskItem) =>
        hydrateActionItem((current) =>
          current && taskItemResultKey(current) === key ? shown : current
        )
      savingItems.current.add(key)
      show(changed)
      try {
        const updated = await writeHostedState(client, item, closing)
        if (updated.ok === false) {
          throw new Error(
            updated.error ??
              translate('tasks.projectBoard.updateStatusFailed', 'Failed to update status')
          )
        }
        savingItems.current.delete(key)
        refreshList(item)
        if (!result.isSameHost()) {
          return
        }
        triggerSuccess()
        result.publishSuccess(nextState)
        const name = { item: taskReference(item) }
        if (closing) {
          showActionToast(translate('tasks.itemActions.closed', 'Closed {{item}}', name), {
            label: translate('bots.access.undo', 'Undo'),
            onPress: () => setUndoing(changed)
          })
        } else {
          showActionToast(translate('tasks.itemActions.reopened', 'Reopened {{item}}', name))
        }
      } catch (err) {
        savingItems.current.delete(key)
        show(item)
        if (!result.isSameHost()) {
          return
        }
        triggerError()
        setError(
          err instanceof Error
            ? err.message
            : translate('tasks.projectBoard.updateStatusFailed', 'Failed to update status'),
          item,
          undefined,
          changed.status
        )
      } finally {
        finish()
      }
    },
    [
      captureTaskListRefresh,
      claimItemResult,
      clearErrors,
      client,
      hydrateActionItem,
      savingItems,
      setError,
      showActionToast,
      tryBeginMutation
    ]
  )
  // Undo waits for a change still on its way, such as a comment.
  useEffect(() => {
    if (!undoing || mutatingStatus) {
      return
    }
    setUndoing(null)
    const isOpen =
      actionItem !== null &&
      actionItem.provider === undoing.provider &&
      taskItemResultKey(actionItem) === taskItemResultKey(undoing)
    const closed = isOpen ? actionItem : undoing
    // Someone may have reopened it already.
    if (closed.source.state === 'closed') {
      void toggleHostedState(closed)
    }
  }, [actionItem, mutatingStatus, toggleHostedState, undoing])

  return { ...model, itemToast, toggleHostedState }
}

export type GitlabGithubStatusActionsModel = ListAndDetailEffectsModel &
  ReturnType<typeof useMobileTasksGitlabGithubStatusActions>
