import { toast } from 'sonner'
import { useAppStore } from '@/store'
import type { useImmediateMutation } from '@/hooks/useImmediateMutation'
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
  run: GHEditMutationRun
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
          repoHostId: item.repoHostId,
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
  run,
  onLabelsChange,
  patchProjectRowIfNeeded,
  onMutated
}: GHEditMutationBase & {
  label: string
  labelColor?: string
  localLabels: string[]
  onLabelsChange: (labels: string[]) => void
}): void {
  const isAdding = !localLabels.includes(label)
  let settle: (success: boolean) => GitHubWorkItem = () => item
  const prevLabels = localLabels
  const newLabels = isAdding ? [...prevLabels, label] : prevLabels.filter((l) => l !== label)
  let labelColorsPatch: Record<string, string> | undefined
  if (isAdding && labelColor) {
    labelColorsPatch = {}
    setGitHubLabelColor(labelColorsPatch, label, labelColor)
  }

  void run('labels', {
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
    onOptimistic: () => {
      settle = beginEdit({ ...item, labels: localLabels }, sourceContext, {
        labels: { [label]: isAdding },
        ...(labelColorsPatch ? { labelColors: labelColorsPatch } : {})
      })
      onLabelsChange(newLabels)
      patchProjectRowIfNeeded({
        labels: newLabels,
        ...(labelColorsPatch ? { labelColors: labelColorsPatch } : {})
      })
    },
    onRevert: () => {
      const current = settle(false)
      onLabelsChange(current.labels)
      patchProjectRowIfNeeded({ labels: current.labels })
    },
    onSuccess: () => {
      settle(true)
      useAppStore.getState().recordFeatureInteraction('github-tasks')
      onMutated()
    },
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
  run,
  setLocalAssignees,
  patchProjectRowIfNeeded,
  onMutated
}: GHEditMutationBase & {
  login: string
  localAssignees: string[]
  setLocalAssignees: (value: string[]) => void
}): void {
  const isAssigned = localAssignees.includes(login)
  const prevAssignees = localAssignees
  const newAssignees = isAssigned
    ? prevAssignees.filter((l) => l !== login)
    : [...prevAssignees, login]

  const change = {
    assignees: { [login.toLowerCase()]: isAssigned ? null : { login, name: null, avatarUrl: '' } }
  }
  let settle: (success: boolean) => GitHubWorkItem = () => item
  void run('assignees', {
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
    onOptimistic: () => {
      settle = beginEdit(
        {
          ...item,
          assignees: localAssignees.map(
            (login) =>
              item.assignees?.find((user) => user.login.toLowerCase() === login.toLowerCase()) ?? {
                login,
                name: null,
                avatarUrl: ''
              }
          )
        },
        sourceContext,
        change
      )
      setLocalAssignees(newAssignees)
      patchProjectRowIfNeeded({ assignees: newAssignees })
    },
    onRevert: () => {
      const accepted = settle(false)
      const current = accepted.assignees?.map((user) => user.login) ?? prevAssignees
      setLocalAssignees(current)
      patchProjectRowIfNeeded({ assignees: current })
    },
    onSuccess: () => {
      settle(true)
      useAppStore.getState().recordFeatureInteraction('github-tasks')
      onMutated()
    },
    onError: (err) => toast.error(err)
  })
}
