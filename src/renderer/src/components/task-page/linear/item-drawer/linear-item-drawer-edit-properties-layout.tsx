import React, { useId, useState } from 'react'
import { Calendar, Gauge, LoaderCircle, UserRound, X } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/class-names'
import { LinearPriorityIcon } from '@/components/task-page/linear/issues/linear-priority-icon'
import { LinearStatusIcon } from '@/components/task-page/linear/issues/linear-status-icon'
import { getLinearPriorityLabel } from '@/components/task-page/task-page-localized-options'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { translateUnassignedLabel } from '@/i18n/unassigned-label'
import {
  LINEAR_EDIT_MENU_ITEM_CLASS,
  LINEAR_EDIT_MENU_ITEM_WITH_ICON_CLASS,
  LINEAR_ESTIMATE_PRESETS,
  LinearEditChipAdornment,
  formatLinearEstimateLabel
} from '@/components/task-page/linear/item-drawer/linear-item-drawer-edit-controls'
import type { LinearIssueEditController } from '@/components/task-page/linear/item-drawer/linear-item-drawer-edit-controller'
import { LinearIssueLabelsProperty } from '@/components/task-page/linear/item-drawer/linear-item-drawer-labels-property'

const PROPERTY_ROW_CLASS =
  'flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-md px-2 text-left text-[13px] text-foreground transition hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-70'
const PROPERTY_ICON_CLASS = 'size-3.5 shrink-0 text-muted-foreground'

function LinearIssuePropertiesPanel({
  controller,
  t
}: {
  controller: LinearIssueEditController
  t: Translate
}): React.JSX.Element {
  const [statusOpen, setStatusOpen] = useState(false)
  const [priorityOpen, setPriorityOpen] = useState(false)
  const [assigneeOpen, setAssigneeOpen] = useState(false)
  const [dueDateOpen, setDueDateOpen] = useState(false)
  const dueDateInputId = useId()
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
    dueDatePending,
    localDueDate,
    handleDueDateChange,
    estimatePopoverOpen,
    handleEstimatePopoverOpenChange,
    estimatePending,
    localEstimate,
    handleEstimateChange,
    estimateInput,
    setEstimateInput,
    handleEstimateSubmit
  } = controller

  return (
    <div className="space-y-4">
      <section className="space-y-0.5">
        <div className="px-2 pb-1 text-2xs font-semibold uppercase tracking-wider text-muted-foreground">
          {t('auto.components.LinearItemDrawer.dd304de85a', 'Properties')}
        </div>

        <Popover open={statusOpen} onOpenChange={setStatusOpen}>
          <PopoverTrigger asChild>
            <button
              type="button"
              disabled={statePending}
              className={PROPERTY_ROW_CLASS}
              aria-busy={statePending || states.loading}
            >
              <LinearStatusIcon type={localState.type} color={localState.color} />
              <span className="min-w-0 flex-1 truncate font-medium">{localState.name}</span>
              <LinearEditChipAdornment loading={states.loading} pending={statePending} />
            </button>
          </PopoverTrigger>
          <PopoverContent className="w-52" align="start">
            <div className="max-h-60 overflow-y-auto scrollbar-sleek p-1">
              {states.error ? (
                <div className="px-2 py-3 text-center text-xs text-destructive">{states.error}</div>
              ) : states.loading ? (
                <div className="flex items-center gap-2 px-2 py-3 text-xs text-muted-foreground">
                  <LoaderCircle className="size-3 animate-spin" />
                  {t('auto.components.LinearItemDrawer.59b6cd3706', 'Loading states')}
                </div>
              ) : states.data.length > 0 ? (
                states.data.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => {
                      setStatusOpen(false)
                      handleStateChange(s.id)
                    }}
                    className={cn(
                      LINEAR_EDIT_MENU_ITEM_WITH_ICON_CLASS,
                      currentStateId === s.id && 'bg-accent/60 font-medium'
                    )}
                  >
                    <LinearStatusIcon type={s.type} color={s.color} />
                    <span className="truncate">{s.name}</span>
                  </button>
                ))
              ) : (
                <div className="px-2 py-3 text-center text-xs text-muted-foreground">
                  {t('auto.components.LinearItemDrawer.780ea6ed89', 'No states found')}
                </div>
              )}
            </div>
          </PopoverContent>
        </Popover>

        <Popover open={priorityOpen} onOpenChange={setPriorityOpen}>
          <PopoverTrigger asChild>
            <button
              type="button"
              disabled={priorityPending}
              className={PROPERTY_ROW_CLASS}
              aria-busy={priorityPending}
            >
              <LinearPriorityIcon priority={localPriority} className="size-3.5" />
              <span
                className={cn(
                  'min-w-0 flex-1 truncate',
                  localPriority === 0 ? 'text-muted-foreground' : 'font-medium'
                )}
              >
                {getLinearPriorityLabel(localPriority)}
              </span>
              <LinearEditChipAdornment pending={priorityPending} />
            </button>
          </PopoverTrigger>
          <PopoverContent className="w-40" align="start">
            <div className="p-1">
              {[1, 2, 3, 4, 0].map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => {
                    setPriorityOpen(false)
                    handlePriorityChange(String(p))
                  }}
                  className={cn(
                    LINEAR_EDIT_MENU_ITEM_WITH_ICON_CLASS,
                    localPriority === p && 'bg-accent/60 font-medium'
                  )}
                >
                  <LinearPriorityIcon priority={p} className="size-3.5" />
                  <span>{getLinearPriorityLabel(p)}</span>
                </button>
              ))}
            </div>
          </PopoverContent>
        </Popover>

        <Popover open={assigneeOpen} onOpenChange={setAssigneeOpen}>
          <PopoverTrigger asChild>
            <button
              type="button"
              disabled={assigneePending}
              className={PROPERTY_ROW_CLASS}
              aria-busy={assigneePending || members.loading}
            >
              {localAssignee?.avatarUrl ? (
                <img
                  src={localAssignee.avatarUrl}
                  alt=""
                  className="size-4 shrink-0 rounded-full object-cover"
                />
              ) : (
                <UserRound className={PROPERTY_ICON_CLASS} />
              )}
              <span
                className={cn(
                  'min-w-0 flex-1 truncate',
                  localAssignee ? 'font-medium' : 'text-muted-foreground'
                )}
              >
                {localAssignee ? localAssignee.displayName : translateUnassignedLabel()}
              </span>
              <LinearEditChipAdornment loading={members.loading} pending={assigneePending} />
            </button>
          </PopoverTrigger>
          <PopoverContent className="w-52" align="start">
            <div className="max-h-60 overflow-y-auto scrollbar-sleek p-1">
              <button
                type="button"
                onClick={() => {
                  setAssigneeOpen(false)
                  handleAssigneeChange('__unassign__')
                }}
                className={cn(
                  LINEAR_EDIT_MENU_ITEM_CLASS,
                  !localAssignee && 'bg-accent/60 font-medium'
                )}
              >
                {translateUnassignedLabel()}
              </button>
              {members.error ? (
                <div className="px-2 py-3 text-center text-xs text-destructive">
                  {members.error}
                </div>
              ) : members.loading ? (
                <div className="flex items-center gap-2 px-2 py-3 text-xs text-muted-foreground">
                  <LoaderCircle className="size-3 animate-spin" />
                  {t('auto.components.LinearItemDrawer.b2376d0179', 'Loading members')}
                </div>
              ) : (
                members.data.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => {
                      setAssigneeOpen(false)
                      handleAssigneeChange(m.id)
                    }}
                    className={cn(
                      LINEAR_EDIT_MENU_ITEM_WITH_ICON_CLASS,
                      localAssignee?.id === m.id && 'bg-accent/60 font-medium'
                    )}
                  >
                    {m.avatarUrl ? (
                      <img
                        src={m.avatarUrl}
                        alt=""
                        className="size-4 shrink-0 rounded-full object-cover"
                      />
                    ) : (
                      <span className="flex size-4 shrink-0 items-center justify-center rounded-full bg-muted text-3xs font-medium text-muted-foreground">
                        {m.displayName.charAt(0).toUpperCase()}
                      </span>
                    )}
                    <span className="truncate">{m.displayName}</span>
                  </button>
                ))
              )}
            </div>
          </PopoverContent>
        </Popover>

        <div className="group/due relative flex items-center">
          <Popover open={dueDateOpen} onOpenChange={setDueDateOpen}>
            <PopoverTrigger asChild>
              <button
                type="button"
                disabled={dueDatePending}
                className={cn(PROPERTY_ROW_CLASS, localDueDate && 'pr-7')}
                aria-busy={dueDatePending}
              >
                <Calendar className={PROPERTY_ICON_CLASS} />
                <span
                  className={cn(
                    'min-w-0 flex-1 truncate',
                    localDueDate ? 'font-medium' : 'text-muted-foreground'
                  )}
                >
                  {localDueDate ??
                    t('auto.components.LinearItemDrawer.dueDatePlaceholder', 'Set due date')}
                </span>
                <LinearEditChipAdornment pending={dueDatePending} />
              </button>
            </PopoverTrigger>
            <PopoverContent className="w-56" align="start">
              <div className="space-y-2 p-3">
                <label
                  htmlFor={dueDateInputId}
                  className="block text-2xs font-medium text-muted-foreground"
                >
                  {t('auto.components.LinearItemDrawer.dueDateLabel', 'Due date')}
                </label>
                <Input
                  id={dueDateInputId}
                  type="date"
                  density="compact"
                  value={localDueDate ?? ''}
                  onChange={(event) => {
                    setDueDateOpen(false)
                    handleDueDateChange(event.target.value || null)
                  }}
                />
                {localDueDate ? (
                  <Button
                    type="button"
                    variant="ghost-muted"
                    size="xs"
                    className="w-full justify-start"
                    onClick={() => {
                      setDueDateOpen(false)
                      handleDueDateChange(null)
                    }}
                  >
                    {t('auto.components.LinearItemDrawer.ceeb8c6153', 'Clear')}
                  </Button>
                ) : null}
              </div>
            </PopoverContent>
          </Popover>
          {localDueDate ? (
            <button
              type="button"
              onClick={() => handleDueDateChange(null)}
              aria-label={t('auto.components.LinearItemDrawer.clearDueDate', 'Clear due date')}
              className="absolute right-1.5 rounded p-0.5 text-muted-foreground opacity-0 transition hover:bg-muted hover:text-foreground group-hover/due:opacity-100 focus-visible:opacity-100"
            >
              <X className="size-3" />
            </button>
          ) : null}
        </div>

        <Popover open={estimatePopoverOpen} onOpenChange={handleEstimatePopoverOpenChange}>
          <PopoverTrigger asChild>
            <button
              type="button"
              disabled={estimatePending}
              className={PROPERTY_ROW_CLASS}
              aria-busy={estimatePending}
            >
              <Gauge className={PROPERTY_ICON_CLASS} />
              <span
                className={cn(
                  'min-w-0 flex-1 truncate',
                  localEstimate != null ? 'font-medium' : 'text-muted-foreground'
                )}
              >
                {formatLinearEstimateLabel(localEstimate, t)}
              </span>
              <LinearEditChipAdornment pending={estimatePending} />
            </button>
          </PopoverTrigger>
          <PopoverContent className="w-64" align="start">
            <div className="space-y-3 p-3">
              <div className="grid grid-cols-5 gap-1.5">
                {LINEAR_ESTIMATE_PRESETS.map((estimate) => (
                  <button
                    key={estimate}
                    type="button"
                    onClick={() => handleEstimateChange(estimate)}
                    className={cn(
                      'flex h-8 cursor-pointer items-center justify-center rounded-md border border-border text-sm hover:bg-accent',
                      localEstimate === estimate && 'border-primary bg-accent text-foreground'
                    )}
                  >
                    {estimate}
                  </button>
                ))}
              </div>
              <Input
                density="compact"
                value={estimateInput}
                onChange={(event) => setEstimateInput(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    handleEstimateSubmit()
                  }
                }}
                inputMode="numeric"
                placeholder={t('auto.components.LinearItemDrawer.fbb90300e2', 'Custom estimate')}
              />
              <div className="flex items-center justify-between gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => handleEstimateChange(null)}
                >
                  {t('auto.components.LinearItemDrawer.ceeb8c6153', 'Clear')}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  onClick={handleEstimateSubmit}
                  disabled={estimatePending}
                >
                  {estimatePending ? <LoaderCircle className="size-3.5 animate-spin" /> : null}
                  {t('auto.components.LinearItemDrawer.b5675b0694', 'Save')}
                </Button>
              </div>
            </div>
          </PopoverContent>
        </Popover>
      </section>

      <LinearIssueLabelsProperty
        controller={controller}
        rowClassName={PROPERTY_ROW_CLASS}
        iconClassName={PROPERTY_ICON_CLASS}
        t={t}
      />
    </div>
  )
}

export function renderLinearIssuePropertiesLayout(
  controller: LinearIssueEditController,
  t: Translate = translate
): React.JSX.Element {
  return <LinearIssuePropertiesPanel controller={controller} t={t} />
}
