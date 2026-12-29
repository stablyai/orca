import { toast } from 'sonner'
import { useAppStore } from '@/store'
import type { useImmediateMutation } from '@/hooks/useImmediateMutation'
import { withPick, type QueuedPick } from '@/hooks/useQueuedPicks'
import {
  buildTaskPageGitHubCloseUpdate,
  type TaskPageGitHubCloseAction
} from '@/components/task-page/github/issue-status/task-page-github-status-actions'
import { beginEdit, isTrackedEdit } from './gh-edit-task-record'
import { assertTaskPageGitHubDialogStateAuthority } from '@/components/task-page/github/mutations/task-page-github-dialog-state-authority'
import { runIssueUpdate } from '@/components/github/github-work-item-edit-mutations'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'
import { setGitHubLabelColor } from '../../../../../shared/github/work-items/label-colors'
import { parseGitHubItemRepository } from '../../../../../shared/github/work-items/work-item-target'
import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '../../../../../shared/github/repositories/repository-identity'
import type { TaskSourceContext } from '../../../../../shared/work-items/task-source-context'
import type { GitHubItemDialogProjectOrigin } from '../load-item-details/github-item-dialog-types'

export type GHEditProjectRowPatch = {
  state?: GitHubWorkItem['state']
  labels?: string[]
  labelColors?: Record<string, string>
  assignees?: string[]
}

export type GHEditMutationRun = ReturnType<typeof useImmediateMutation>['run']

type GHEditMutationBase = {
  item: GitHubWorkItem
  itemNumber: GitHubWorkItem['number']
  itemRepoId: GitHubWorkItem['repoId']
  repoPath: string | null
  sourceContext?: TaskSourceContext | null
  projectOrigin: GitHubItemDialogProjectOrigin | undefined
  issueRepo?: GitHubOwnerRepo | null
  patchProjectRowIfNeeded: (patch: GHEditProjectRowPatch) => void
  onMutated: () => void
}

export function runGHEditStateChange({
  item,
  newState,
  closeAction,
  localState,
  itemNumber,
  itemRepoId,
  repoPath,
  sourceContext,
  projectOrigin,
  issueRepo,
  run,
  onStateChange,
  patchProjectRowIfNeeded,
  onMutated
}: GHEditMutationBase & {
  run: GHEditMutationRun
  newState: 'open' | 'closed'
  closeAction?: TaskPageGitHubCloseAction
  localState: GitHubWorkItem['state']
  onStateChange: (state: GitHubWorkItem['state']) => void
}): void {
  // Why: a close reason still has to reach GitHub even when the item already reads as closed locally.
  if (newState === localState && !closeAction) {
    return
  }
  // The record publishes Tasks copies; the dialog patches only its own state and Project origin row.
  const before = { ...item, state: localState }
  const change = {
    state: newState,
    stateReason: newState === 'closed' ? (closeAction?.stateReason ?? null) : null
  }
  // Set only for an edit a record owns from the start; it settles through that owner.
  let owner: ((success: boolean) => GitHubWorkItem) | undefined
  void run('state', {
    mutate: () =>
      runIssueUpdate({
        repoId: itemRepoId,
        repoPath,
        sourceContext,
        projectOrigin,
        issueRepo,
        number: itemNumber,
        updates:
          newState === 'closed' && closeAction
            ? buildTaskPageGitHubCloseUpdate(closeAction)
            : { state: newState }
      }),
    onOptimistic: () => {
      // An edit no record can own yet touches no stored copy until it is confirmed.
      if (isTrackedEdit(item, sourceContext)) {
        owner = beginEdit(before, sourceContext, change)
      }
      onStateChange(newState)
      patchProjectRowIfNeeded({ state: newState })
    },
    onRevert: () => {
      // Rollback restores what this dialog showed, as main's prevState did.
      const current = owner ? owner(false) : before
      onStateChange(current.state)
      patchProjectRowIfNeeded({ state: current.state })
    },
    onSuccess: () => {
      if (!owner && !isTrackedEdit(item, sourceContext)) {
        // Still no record can own it (no binding, or a server without the item route): main's confirmed
        // hold keeps a lagging search from reopening it; a record that later takes over retires it.
        assertTaskPageGitHubDialogStateAuthority({
          repoId: itemRepoId,
          itemId: item.id,
          state: newState,
          sourceContext,
          ownerRepo: projectOrigin ?? parseGitHubItemRepository(item.url)
        })
      }
      // An edit that began untracked is admitted now: a record that can own it (after a reconnect or
      // upgrade) settles it, else the untracked publisher applies it once.
      const current = (owner ?? beginEdit(before, sourceContext, change))(true)
      useAppStore.getState().recordFeatureInteraction('github-tasks')
      patchProjectRowIfNeeded({ state: current.state })
      onMutated()
    },
    onError: (err) => toast.error(err)
  })
}

export { closeGHEditAsDuplicate } from './gh-edit-close-as-duplicate'

export function runGHEditLabelToggle({
  item,
  label,
  labelColor,
  localLabels,
  itemNumber,
  itemRepoId,
  repoPath,
  sourceContext,
  projectOrigin,
  issueRepo,
  pick,
  onLabelsChange,
  patchProjectRowIfNeeded,
  onMutated
}: GHEditMutationBase & {
  pick: QueuedPick<string[]>
  label: string
  labelColor?: string
  localLabels: string[]
  onLabelsChange: (labels: string[]) => void
}): void {
  const isAdding = !localLabels.includes(label)
  let settle: (success: boolean) => GitHubWorkItem = () => item
  let labelColorsPatch: Record<string, string> | undefined
  if (isAdding && labelColor) {
    labelColorsPatch = {}
    setGitHubLabelColor(labelColorsPatch, label, labelColor)
  }

  pick(localLabels, (labels) => withPick(labels, label, isAdding), {
    mutate: () =>
      runIssueUpdate({
        repoId: itemRepoId,
        repoPath,
        sourceContext,
        projectOrigin,
        issueRepo,
        number: itemNumber,
        updates: isAdding ? { addLabels: [label] } : { removeLabels: [label] }
      }),
    onOptimistic: (labels) => {
      settle = beginEdit(item, sourceContext, {
        labels: { [label]: isAdding },
        ...(labelColorsPatch ? { labelColors: labelColorsPatch } : {})
      })
      onLabelsChange(labels)
      patchProjectRowIfNeeded({
        labels,
        ...(labelColorsPatch ? { labelColors: labelColorsPatch } : {})
      })
    },
    onRevert: (labels) => {
      settle(false)
      onLabelsChange(labels)
      patchProjectRowIfNeeded({ labels })
    },
    onSuccess: () => {
      settle(true)
      useAppStore.getState().recordFeatureInteraction('github-tasks')
    },
    onSaved: onMutated,
    onError: (err) => toast.error(err)
  })
}

export function runGHEditAssigneeToggle({
  item,
  login,
  localAssignees,
  itemNumber,
  itemRepoId,
  repoPath,
  sourceContext,
  projectOrigin,
  issueRepo,
  pick,
  setLocalAssignees,
  patchProjectRowIfNeeded,
  onMutated
}: GHEditMutationBase & {
  pick: QueuedPick<string[]>
  login: string
  localAssignees: string[]
  setLocalAssignees: (value: string[]) => void
}): void {
  const isAssigned = localAssignees.includes(login)
  let settle: (success: boolean) => GitHubWorkItem = () => item
  pick(localAssignees, (assignees) => withPick(assignees, login, !isAssigned), {
    mutate: () =>
      runIssueUpdate({
        repoId: itemRepoId,
        repoPath,
        sourceContext,
        projectOrigin,
        issueRepo,
        number: itemNumber,
        updates: isAssigned ? { removeAssignees: [login] } : { addAssignees: [login] }
      }),
    onOptimistic: (assignees) => {
      settle = beginEdit(item, sourceContext, {
        assignees: {
          [login.toLowerCase()]: isAssigned ? null : { login, name: null, avatarUrl: '' }
        }
      })
      setLocalAssignees(assignees)
      patchProjectRowIfNeeded({ assignees })
    },
    onRevert: (assignees) => {
      settle(false)
      setLocalAssignees(assignees)
      patchProjectRowIfNeeded({ assignees })
    },
    onSuccess: () => {
      settle(true)
      useAppStore.getState().recordFeatureInteraction('github-tasks')
    },
    onSaved: onMutated,
    onError: (err) => toast.error(err)
  })
}
