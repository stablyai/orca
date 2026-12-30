import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import { RefreshCw, X, GitBranch } from 'lucide-react-native'
import { taskStatusActionLabel, isGitHubPrMergeBlocked } from './mobile-tasks-item-comments'
import { itemMergeHead } from '../hosted-review/merge-head'
import { getMergeWaitsHint } from '../hosted-review/mobile-tasks-hosted-review'
import type { ActionSheetAction } from '../../components/sheets/ActionSheetModal'

/** The detail page's status and merge actions, in the lower group of its ⋯ menu. */
export function mobileTasksItemMenuActions(
  model: ConnectionPresentationModel
): ActionSheetAction[] {
  const {
    actionItem,
    detailPayload,
    mutatingStatus,
    setLinearStatusPickerItem,
    setMergeMethodTaskItem,
    setPendingHostedStateChange,
    shownDetail,
    t,
    taskUiReady
  } = model
  // Their sheets need Tasks ready, and kept details may be old, so neither offers a change.
  if (!actionItem || !taskUiReady || shownDetail?.current === false) {
    return []
  }
  const actions: ActionSheetAction[] = []
  const mergeWaitsHint = getMergeWaitsHint(t)
  if (actionItem.provider === 'github' && actionItem.source.state !== 'merged') {
    const closing = actionItem.source.state !== 'closed'
    actions.push({
      label: taskStatusActionLabel(actionItem, t),
      icon: closing ? X : RefreshCw,
      disabled: mutatingStatus,
      onPress: () =>
        setPendingHostedStateChange({
          source: 'task',
          item: actionItem,
          nextState: closing ? 'closed' : 'open'
        })
    })
  }
  if (
    actionItem.provider === 'github' &&
    actionItem.source.type === 'pr' &&
    actionItem.source.state === 'open'
  ) {
    const blocked = isGitHubPrMergeBlocked(actionItem)
    const head = itemMergeHead(actionItem, detailPayload)
    actions.push({
      label: t('tasks.itemActions.mergePullRequest', 'Merge pull request'),
      icon: GitBranch,
      disabled: mutatingStatus || blocked || !head,
      hint: blocked
        ? t('tasks.itemActions.mergeConflicts', 'GitHub reports merge conflicts.')
        : head
          ? undefined
          : mergeWaitsHint,
      onPress: () => (head ? setMergeMethodTaskItem({ item: actionItem, ...head }) : undefined)
    })
  }
  if (
    actionItem.provider === 'gitlab' &&
    actionItem.source.state !== 'merged' &&
    actionItem.source.state !== 'locked'
  ) {
    const closing = actionItem.source.state !== 'closed'
    actions.push({
      label: taskStatusActionLabel(actionItem, t),
      icon: closing ? X : RefreshCw,
      disabled: mutatingStatus,
      onPress: () =>
        setPendingHostedStateChange({
          source: 'task',
          item: actionItem,
          nextState: closing ? 'closed' : 'opened'
        })
    })
  }
  if (
    actionItem.provider === 'gitlab' &&
    actionItem.source.type === 'mr' &&
    actionItem.source.state === 'opened'
  ) {
    const head = itemMergeHead(actionItem, detailPayload)
    actions.push({
      label: t('tasks.itemActions.mergeMergeRequest', 'Merge merge request'),
      icon: GitBranch,
      disabled: mutatingStatus || !head,
      hint: head ? undefined : mergeWaitsHint,
      onPress: () => (head ? setMergeMethodTaskItem({ item: actionItem, ...head }) : undefined)
    })
  }
  if (actionItem.provider === 'linear') {
    actions.push({
      label: t('tasks.itemActions.changeStatus', 'Change status'),
      icon: GitBranch,
      disabled: mutatingStatus,
      onPress: () => setLinearStatusPickerItem(actionItem)
    })
  }
  return actions
}
