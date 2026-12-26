import React from 'react'
import { ChevronDown, Gauge, Tag, UserRound } from 'lucide-react'

import { Popover, PopoverTrigger } from '@/components/ui/popover'
import { getLinearStateMarkerStyle } from '@/components/task-page/linear/issues/linear-state-pill-style'
import { LinearPriorityIcon } from '@/components/task-page/linear/issues/linear-priority-icon'
import { LinearIssueDueDate } from '../issues/linear-issue-due-date'
import { getLinearPriorityLabel } from '@/components/task-page/task-page-localized-options'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { translateUnassignedLabel } from '@/i18n/unassigned-label'
import {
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

export function renderLinearIssuePropertiesLayout(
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
    assigneePending,
    members,
    localAssignee,
    handleAssigneeChange,
    estimatePopoverOpen,
    handleEstimatePopoverOpenChange,
    estimatePending,
    localEstimate,
    handleEstimateChange,
    estimateInput,
    estimateField,
    setEstimateInput,
    handleEstimateSubmit,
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

  const propertyRowClass =
    'flex min-h-9 w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-foreground transition hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-80'
  const propertyIconClass = 'size-4 shrink-0 text-muted-foreground'

  return (
    <div className="space-y-3">
      <section className="rounded-xl border border-border/60 bg-card text-card-foreground shadow-xs">
        <div className="flex h-10 items-center gap-1 border-b border-border/50 px-4 text-sm font-medium text-muted-foreground">
          <span>{t('auto.components.LinearItemDrawer.dd304de85a', 'Properties')}</span>
          <ChevronDown className="size-3.5" />
        </div>
        <div className="space-y-1 p-3">
          <Popover>
            <PopoverTrigger asChild>
              <button
                type="button"
                disabled={statePending}
                className={propertyRowClass}
                aria-busy={statePending || states.loading}
              >
                <span
                  className="inline-block size-2.5 shrink-0 rounded-full"
                  style={getLinearStateMarkerStyle(localState.color)}
                />
                <span className="min-w-0 flex-1 truncate">{localState.name}</span>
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
                className={propertyRowClass}
                aria-busy={priorityPending}
              >
                <LinearPriorityIcon priority={localPriority} />
                <span className="min-w-0 flex-1 truncate">
                  {getLinearPriorityLabel(localPriority)}
                </span>
                <LinearEditChipAdornment pending={priorityPending} />
              </button>
            </PopoverTrigger>
            <LinearPriorityMenu priority={localPriority} onSelect={handlePriorityChange} />
          </Popover>

          <Popover>
            <PopoverTrigger asChild>
              <button
                type="button"
                disabled={assigneePending}
                className={propertyRowClass}
                aria-busy={assigneePending || members.loading}
              >
                {localAssignee?.avatarUrl ? (
                  <img
                    src={localAssignee.avatarUrl}
                    alt=""
                    className="size-4 shrink-0 rounded-full"
                  />
                ) : (
                  <UserRound className={propertyIconClass} />
                )}
                <span className="min-w-0 flex-1 truncate">
                  {localAssignee ? localAssignee.displayName : translateUnassignedLabel()}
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

          <Popover open={estimatePopoverOpen} onOpenChange={handleEstimatePopoverOpenChange}>
            <PopoverTrigger asChild>
              <button
                type="button"
                disabled={estimatePending}
                className={propertyRowClass}
                aria-busy={estimatePending}
              >
                <Gauge className={propertyIconClass} />
                <span className="min-w-0 flex-1 truncate">
                  {formatLinearEstimateLabel(localEstimate, t)}
                </span>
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
          <LinearIssueDueDate dueDate={controller.dueDate} stateType={localState.type} expanded />
        </div>
      </section>

      <section className="rounded-xl border border-border/60 bg-card text-card-foreground shadow-xs">
        <div className="flex h-10 items-center gap-1 border-b border-border/50 px-4 text-sm font-medium text-muted-foreground">
          <span>{t('auto.components.LinearItemDrawer.64bfffc4dd', 'Labels')}</span>
          <ChevronDown className="size-3.5" />
        </div>
        <div className="p-3">
          <Popover open={labelPopoverOpen} onOpenChange={setLabelPopoverOpen}>
            <PopoverTrigger asChild>
              <button
                type="button"
                disabled={labelsPending}
                className={propertyRowClass}
                aria-label={
                  localLabels.length
                    ? t('auto.components.LinearItemDrawer.7f7b89b631', 'Labels: {{value0}}', {
                        value0: localLabels.join(', ')
                      })
                    : t('auto.components.LinearItemDrawer.23886c7eec', 'Add label')
                }
                aria-busy={labelsPending || labels.loading}
              >
                <Tag className={propertyIconClass} />
                <span className="min-w-0 flex-1 truncate">
                  {localLabels.length
                    ? labelSummary
                    : t('auto.components.LinearItemDrawer.23886c7eec', 'Add label')}
                </span>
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
      </section>
    </div>
  )
}
