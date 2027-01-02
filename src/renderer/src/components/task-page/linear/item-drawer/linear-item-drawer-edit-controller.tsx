import { useFieldError } from '@/components/ui/field-error'
import { getLinearSourceScope } from '@/store/slices/linear/linear-slice-scope'
import { writeLinearIssue } from '@/lib/work-items/linear/linear-issue-write'
import {
  taskProviderErrorMessage,
  taskProviderErrorText
} from '@/lib/work-items/task-provider-error-copy'
import { useCallback, useState } from 'react'
import { toast } from 'sonner'

import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  useTeamStates,
  useTeamLabels,
  useTeamMembers
} from '@/lib/work-items/linear/useIssueMetadata'
import { useImmediateMutation } from '@/hooks/useImmediateMutation'
import { useQueuedPicks, withPick } from '@/hooks/useQueuedPicks'
import { linearUpdateIssue } from '@/runtime/linear/runtime-linear-issue-client'
import { translate } from '@/i18n/i18n'
import { formatLinearEstimateInput } from '@/components/task-page/linear/item-drawer/linear-item-drawer-edit-controls'
import type { LinearIssueEditSectionProps } from '@/components/task-page/linear/item-drawer/linear-item-drawer-types'
import { defaultScopeSource } from '@/runtime/hosts/selection/default-creation-host'
import { linearLabelColors } from '#shared/linear/label-colors'

export function useLinearIssueEditController({
  issue,
  editState,
  layout = 'chips',
  sourceContext
}: LinearIssueEditSectionProps) {
  const [labelPopoverOpen, setLabelPopoverOpen] = useState(false)
  const [estimatePopoverOpen, setEstimatePopoverOpen] = useState(false)
  const settings = useAppStoreKey('settings')
  const providerSettings = sourceContext ?? defaultScopeSource(settings)
  const { isPending, run } = useImmediateMutation()
  const { pick: pickLabel, shown: pickedLabelIds } = useQueuedPicks<string[]>()

  const {
    state: localState,
    priority: localPriority,
    estimate: localEstimate,
    assignee: localAssignee
  } = editState
  const [estimateError, setEstimateError] = useState<string | null>(null)
  const estimateField = useFieldError(estimateError)
  const [estimateInput, setEstimateInput] = useState(() => formatLinearEstimateInput(localEstimate))

  const teamId = issue.team?.id || null
  const states = useTeamStates(teamId, providerSettings, issue.workspaceId)
  const labels = useTeamLabels(teamId, providerSettings, issue.workspaceId)
  const members = useTeamMembers(teamId, providerSettings, issue.workspaceId)
  const labelNames = useCallback(
    (ids: string[]) =>
      ids.map((id) => labels.data.find((l) => l.id === id)?.name).filter((n): n is string => !!n),
    [labels.data]
  )
  const labelFields = useCallback(
    (ids: string[]) => ({
      labelIds: ids,
      labels: labelNames(ids),
      labelColors: linearLabelColors(labels.data.filter((label) => ids.includes(label.id)))
    }),
    [labelNames, labels.data]
  )
  const localLabelIds = pickedLabelIds ?? editState.labelIds
  const localLabels = pickedLabelIds ? labelNames(pickedLabelIds) : editState.labels

  const handleEstimatePopoverOpenChange = useCallback(
    (open: boolean) => {
      setEstimatePopoverOpen(open)
      setEstimateError(null)
      if (open) {
        setEstimateInput(formatLinearEstimateInput(localEstimate))
      }
    },
    [localEstimate]
  )

  const handleStateChange = useCallback(
    (stateId: string) => {
      const newState = states.data.find((s) => s.id === stateId)
      if (!newState) {
        return
      }

      const stateValue = {
        name: newState.name,
        type: newState.type,
        color: newState.color,
        position: newState.position
      }

      const scope = getLinearSourceScope(providerSettings)
      run('state', {
        mutate: () =>
          writeLinearIssue(
            { ...issue, ...editState },
            { state: stateValue },
            providerSettings,
            () => linearUpdateIssue(providerSettings, issue.id, { stateId }, issue.workspaceId)
          ),
        onSuccess: () => {
          useAppStore.getState().invalidateLinearIssueLists({ scope })
          useAppStore.getState().recordFeatureInteraction('linear-tasks')
        },
        formatError: taskProviderErrorMessage,
        onError: (err) => toast.error(taskProviderErrorText(err))
      })
    },
    [issue, editState, providerSettings, states.data, run]
  )

  const handlePriorityChange = useCallback(
    (value: string) => {
      const priority = Number.parseInt(value, 10)
      const scope = getLinearSourceScope(providerSettings)
      run('priority', {
        mutate: () =>
          writeLinearIssue({ ...issue, ...editState }, { priority }, providerSettings, () =>
            linearUpdateIssue(providerSettings, issue.id, { priority }, issue.workspaceId)
          ),
        onSuccess: () => {
          useAppStore.getState().invalidateLinearIssueLists({ scope })
          useAppStore.getState().recordFeatureInteraction('linear-tasks')
        },
        formatError: taskProviderErrorMessage,
        onError: (err) => toast.error(taskProviderErrorText(err))
      })
    },
    [issue, editState, providerSettings, run]
  )

  const handleEstimateChange = useCallback(
    (estimate: number | null) => {
      setEstimatePopoverOpen(false)
      run('estimate', {
        mutate: () =>
          writeLinearIssue({ ...issue, ...editState }, { estimate }, providerSettings, () =>
            linearUpdateIssue(providerSettings, issue.id, { estimate }, issue.workspaceId)
          ),
        onSuccess: () => {
          useAppStore.getState().recordFeatureInteraction('linear-tasks')
        },
        formatError: taskProviderErrorMessage,
        onError: (err) => toast.error(taskProviderErrorText(err))
      })
    },
    [issue, editState, providerSettings, run]
  )

  const handleEstimateSubmit = useCallback(() => {
    const trimmed = estimateInput.trim()
    if (!trimmed) {
      handleEstimateChange(null)
      return
    }

    const estimate = Number(trimmed)
    if (!Number.isInteger(estimate) || estimate < 0) {
      setEstimateError(
        translate(
          'auto.components.LinearItemDrawer.0be31fef8e',
          'Estimate must be a non-negative integer'
        )
      )
      return
    }

    handleEstimateChange(estimate)
  }, [estimateInput, handleEstimateChange])

  const handleAssigneeChange = useCallback(
    (memberId: string) => {
      const assigneeId = memberId === '__unassign__' ? null : memberId
      const member = members.data.find((m) => m.id === memberId)
      const newAssignee = member
        ? { id: member.id, displayName: member.displayName, avatarUrl: member.avatarUrl }
        : undefined
      const scope = getLinearSourceScope(providerSettings)
      run('assignee', {
        mutate: () =>
          writeLinearIssue(
            { ...issue, ...editState },
            { assignee: newAssignee },
            providerSettings,
            () => linearUpdateIssue(providerSettings, issue.id, { assigneeId }, issue.workspaceId)
          ),
        onSuccess: () => {
          useAppStore.getState().invalidateLinearIssueLists({ scope })
          useAppStore.getState().recordFeatureInteraction('linear-tasks')
        },
        formatError: taskProviderErrorMessage,
        onError: (err) => toast.error(taskProviderErrorText(err))
      })
    },
    [issue, editState, providerSettings, members.data, run]
  )

  const handleLabelToggle = useCallback(
    (labelId: string) => {
      const isRemoving = localLabelIds.includes(labelId)
      const scope = getLinearSourceScope(providerSettings)
      pickLabel(localLabelIds, (ids) => withPick(ids, labelId, !isRemoving), {
        mutate: (labelIds, savedLabelIds) =>
          writeLinearIssue(
            {
              ...issue,
              ...editState,
              ...(savedLabelIds === editState.labelIds ? {} : labelFields(savedLabelIds))
            },
            labelFields(labelIds),
            providerSettings,
            () =>
              linearUpdateIssue(
                providerSettings,
                issue.id,
                {
                  // An older host ignores the single change and saves the whole list.
                  labelIds,
                  ...(isRemoving ? { removedLabelIds: [labelId] } : { addedLabelIds: [labelId] })
                },
                issue.workspaceId
              )
          ),
        onSuccess: () => {
          useAppStore.getState().recordFeatureInteraction('linear-tasks')
        },
        onSaved: () => {
          useAppStore.getState().invalidateLinearIssueLists({ scope })
        },
        formatError: taskProviderErrorMessage,
        onError: (err) => toast.error(taskProviderErrorText(err))
      })
    },
    [issue, editState, localLabelIds, providerSettings, labelFields, pickLabel]
  )

  const currentStateId = states.data.find(
    (s) => s.name === localState.name && s.type === localState.type
  )?.id
  const statePending = isPending('state')
  const priorityPending = isPending('priority')
  const estimatePending = isPending('estimate')
  const assigneePending = isPending('assignee')
  const labelsPending = pickedLabelIds !== null
  const labelSummary =
    localLabels.length === 0
      ? '+ Label'
      : localLabels.length === 1
        ? localLabels[0]
        : `${localLabels[0]} +${localLabels.length - 1}`

  const checkIcon = (
    <svg className="size-2.5" viewBox="0 0 12 12" fill="none">
      <path
        d="M2 6l3 3 5-5"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )

  return {
    layout,
    dueDate: issue.dueDate,
    labelPopoverOpen,
    setLabelPopoverOpen,
    estimatePopoverOpen,
    localState,
    localPriority,
    localEstimate,
    localAssignee,
    localLabelIds,
    localLabels,
    estimateInput,
    estimateField,
    setEstimateInput: (value: string) => {
      setEstimateError(null)
      setEstimateInput(value)
    },
    states,
    labels,
    members,
    handleEstimatePopoverOpenChange,
    handleStateChange,
    handlePriorityChange,
    handleEstimateChange,
    handleEstimateSubmit,
    handleAssigneeChange,
    handleLabelToggle,
    currentStateId,
    statePending,
    priorityPending,
    estimatePending,
    assigneePending,
    labelsPending,
    labelSummary,
    checkIcon
  }
}

export type LinearIssueEditController = ReturnType<typeof useLinearIssueEditController>
