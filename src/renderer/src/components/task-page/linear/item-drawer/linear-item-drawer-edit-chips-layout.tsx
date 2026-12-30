import React from 'react'
import { Popover, PopoverTrigger } from '@/components/ui/popover'
import {
  getLinearStateMarkerStyle,
  getLinearStatePillStyle
} from '@/components/task-page/linear/issues/linear-state-pill-style'
import { LinearPriorityIcon } from '@/components/task-page/linear/issues/linear-priority-icon'
import { LinearIssueDueDate } from '../issues/linear-issue-due-date'
import { getLinearPriorityLabel } from '@/components/task-page/task-page-localized-options'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import {
  LINEAR_EDIT_CHIP_CLASS,
  LinearEditChipAdornment,
  formatLinearEstimateLabel
} from '@/components/task-page/linear/item-drawer/linear-item-drawer-edit-controls'
import {
  LinearAssigneeMenu,
  LinearEstimateMenu,
  LinearLabelMenu,
  LinearPriorityMenu,
  LinearStateMenu
} from '@/components/task-page/linear/item-drawer/linear-item-drawer-edit-menus'
import type { LinearIssueEditController } from '@/components/task-page/linear/item-drawer/linear-item-drawer-edit-controller'

export function renderLinearIssueChipsLayout(
  controller: LinearIssueEditController,
  t: Translate = translate
): React.JSX.Element {
  const {
    statePending,
    states,
    localState,
    currentStateId,
    handleStateChange,
    priorityPending,
    localPriority,
    handlePriorityChange,
    estimatePopoverOpen,
    handleEstimatePopoverOpenChange,
    estimatePending,
    localEstimate,
    handleEstimateChange,
    estimateInput,
    estimateField,
    setEstimateInput,
    handleEstimateSubmit,
    assigneePending,
    members,
    localAssignee,
    handleAssigneeChange,
    labelPopoverOpen,
    setLabelPopoverOpen,
    labelsPending,
    localLabels,
    labelSummary,
    labels,
    localLabelIds,
    handleLabelToggle,
    checkIcon
  } = controller

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border/60 px-4 py-2.5">
      <Popover>
        <PopoverTrigger asChild>
          <button
            type="button"
            disabled={statePending}
            className={LINEAR_EDIT_CHIP_CLASS}
            style={getLinearStatePillStyle(localState.color)}
            aria-busy={statePending || states.loading}
          >
            <span
              className="inline-block size-2 shrink-0 rounded-full"
              style={getLinearStateMarkerStyle(localState.color)}
            />
            <span className="truncate">{localState.name}</span>
            <LinearEditChipAdornment loading={states.loading} pending={statePending} />
          </button>
        </PopoverTrigger>
        <LinearStateMenu
          states={states}
          currentStateId={currentStateId}
          onSelect={handleStateChange}
        />
      </Popover>

      <Popover>
        <PopoverTrigger asChild>
          <button
            type="button"
            disabled={priorityPending}
            className={LINEAR_EDIT_CHIP_CLASS}
            aria-busy={priorityPending}
          >
            <LinearPriorityIcon priority={localPriority} />
            <span className="truncate">{getLinearPriorityLabel(localPriority)}</span>
            <LinearEditChipAdornment pending={priorityPending} />
          </button>
        </PopoverTrigger>
        <LinearPriorityMenu priority={localPriority} onSelect={handlePriorityChange} />
      </Popover>

      <Popover open={estimatePopoverOpen} onOpenChange={handleEstimatePopoverOpenChange}>
        <PopoverTrigger asChild>
          <button
            type="button"
            disabled={estimatePending}
            className={LINEAR_EDIT_CHIP_CLASS}
            aria-busy={estimatePending}
          >
            <span className="truncate">{formatLinearEstimateLabel(localEstimate, t)}</span>
            <LinearEditChipAdornment pending={estimatePending} />
          </button>
        </PopoverTrigger>
        <LinearEstimateMenu
          estimate={localEstimate}
          pending={estimatePending}
          input={estimateInput}
          inputField={estimateField}
          onInputChange={setEstimateInput}
          onChange={handleEstimateChange}
          onSubmit={handleEstimateSubmit}
        />
      </Popover>

      <Popover>
        <PopoverTrigger asChild>
          <button
            type="button"
            disabled={assigneePending}
            className={LINEAR_EDIT_CHIP_CLASS}
            aria-busy={assigneePending || members.loading}
          >
            <span className="truncate">
              {localAssignee
                ? localAssignee.displayName
                : t('auto.components.LinearItemDrawer.d71cd3003e', '+ Assignee')}
            </span>
            <LinearEditChipAdornment loading={members.loading} pending={assigneePending} />
          </button>
        </PopoverTrigger>
        <LinearAssigneeMenu
          members={members}
          assigneeId={localAssignee?.id}
          onSelect={handleAssigneeChange}
        />
      </Popover>

      <LinearIssueDueDate dueDate={controller.dueDate} stateType={localState.type} />

      <Popover open={labelPopoverOpen} onOpenChange={setLabelPopoverOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            disabled={labelsPending}
            className={LINEAR_EDIT_CHIP_CLASS}
            aria-label={
              localLabels.length
                ? t('auto.components.LinearItemDrawer.7f7b89b631', 'Labels: {{value0}}', {
                    value0: localLabels.join(', ')
                  })
                : t('auto.components.LinearItemDrawer.23886c7eec', 'Add label')
            }
            aria-busy={labelsPending || labels.loading}
          >
            <span className="truncate">{labelSummary}</span>
            <LinearEditChipAdornment loading={labels.loading} pending={labelsPending} />
          </button>
        </PopoverTrigger>
        <LinearLabelMenu
          labels={labels}
          selectedIds={localLabelIds}
          checkIcon={checkIcon}
          onToggle={handleLabelToggle}
        />
      </Popover>
    </div>
  )
}
