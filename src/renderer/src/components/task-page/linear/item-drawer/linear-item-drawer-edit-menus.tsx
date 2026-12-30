import React from 'react'
import { LoaderCircle } from 'lucide-react'

import { Button } from '@/components/ui/button'
import type { useFieldError } from '@/components/ui/field-error'
import { Input } from '@/components/ui/input'
import { PopoverClose, PopoverContent } from '@/components/ui/popover'
import { cn } from '@/lib/class-names'
import type { MetadataListState } from '@/lib/work-items/metadata/useMetadataListRequest'
import { LinearPriorityIcon } from '@/components/task-page/linear/issues/linear-priority-icon'
import { getLinearPriorityLabel } from '@/components/task-page/task-page-localized-options'
import { useTranslate } from '@/i18n/use-translate'
import {
  LINEAR_EDIT_MENU_ITEM_CLASS,
  LINEAR_EDIT_MENU_ITEM_WITH_ICON_CLASS,
  LINEAR_ESTIMATE_PRESETS
} from '@/components/task-page/linear/item-drawer/linear-item-drawer-edit-controls'
import type {
  LinearLabel,
  LinearMember,
  LinearWorkflowState
} from '../../../../../../shared/linear/workspace-types'

export function LinearStateMenu({
  states,
  currentStateId,
  onSelect
}: {
  states: MetadataListState<LinearWorkflowState>
  currentStateId: string | undefined
  onSelect: (stateId: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <PopoverContent className="popover-scroll-content scrollbar-sleek w-48 p-1" align="start">
      {states.error ? (
        <div className="px-2 py-3 text-center text-[12px] text-destructive">{states.error}</div>
      ) : states.loading ? (
        <div className="flex items-center gap-2 px-2 py-3 text-[12px] text-muted-foreground">
          <LoaderCircle className="size-3 animate-spin" />
          {t('auto.components.LinearItemDrawer.59b6cd3706', 'Loading states')}
        </div>
      ) : states.data.length > 0 ? (
        <div>
          {states.data.map((s) => (
            <PopoverClose
              key={s.id}
              type="button"
              onClick={() => onSelect(s.id)}
              className={cn(
                LINEAR_EDIT_MENU_ITEM_WITH_ICON_CLASS,
                currentStateId === s.id && 'bg-accent/50'
              )}
            >
              <span
                className="inline-block size-2 rounded-full"
                style={{ backgroundColor: s.color }}
              />
              {s.name}
            </PopoverClose>
          ))}
        </div>
      ) : (
        <div className="px-2 py-3 text-center text-[12px] text-muted-foreground">
          {t('auto.components.LinearItemDrawer.780ea6ed89', 'No states found')}
        </div>
      )}
    </PopoverContent>
  )
}

export function LinearPriorityMenu({
  priority,
  onSelect
}: {
  priority: number
  onSelect: (value: string) => void
}): React.JSX.Element {
  return (
    <PopoverContent className="w-36 p-1" align="start">
      {[0, 1, 2, 3, 4].map((p) => (
        <PopoverClose
          key={p}
          type="button"
          onClick={() => onSelect(String(p))}
          className={cn(LINEAR_EDIT_MENU_ITEM_WITH_ICON_CLASS, priority === p && 'bg-accent/50')}
        >
          <LinearPriorityIcon priority={p} />
          {getLinearPriorityLabel(p)}
        </PopoverClose>
      ))}
    </PopoverContent>
  )
}

export function LinearAssigneeMenu({
  members,
  assigneeId,
  onSelect
}: {
  members: MetadataListState<LinearMember>
  assigneeId: string | undefined
  onSelect: (memberId: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <PopoverContent className="popover-scroll-content scrollbar-sleek w-48 p-1" align="start">
      <div>
        <PopoverClose
          type="button"
          onClick={() => onSelect('__unassign__')}
          className={cn(LINEAR_EDIT_MENU_ITEM_CLASS, assigneeId === undefined && 'bg-accent/50')}
        >
          {t('common.unassigned', 'Unassigned')}
        </PopoverClose>
        {members.error ? (
          <div className="px-2 py-3 text-center text-[12px] text-destructive">{members.error}</div>
        ) : members.loading ? (
          <div className="flex items-center gap-2 px-2 py-3 text-[12px] text-muted-foreground">
            <LoaderCircle className="size-3 animate-spin" />
            {t('auto.components.LinearItemDrawer.b2376d0179', 'Loading members')}
          </div>
        ) : (
          members.data.map((m) => (
            <PopoverClose
              key={m.id}
              type="button"
              onClick={() => onSelect(m.id)}
              className={cn(LINEAR_EDIT_MENU_ITEM_CLASS, assigneeId === m.id && 'bg-accent/50')}
            >
              {m.displayName}
            </PopoverClose>
          ))
        )}
      </div>
    </PopoverContent>
  )
}

export function LinearEstimateMenu({
  estimate,
  pending,
  input,
  inputField,
  onInputChange,
  onChange,
  onSubmit
}: {
  estimate: number | null | undefined
  pending: boolean
  input: string
  inputField: ReturnType<typeof useFieldError>
  onInputChange: (value: string) => void
  onChange: (estimate: number | null) => void
  onSubmit: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <PopoverContent className="w-64 p-3" align="start">
      <div className="space-y-3">
        <div className="grid grid-cols-5 gap-1.5">
          {LINEAR_ESTIMATE_PRESETS.map((preset) => (
            <button
              key={preset}
              type="button"
              onClick={() => onChange(preset)}
              className={cn(
                'flex h-8 items-center justify-center rounded-md border border-border text-sm hover:bg-accent',
                estimate === preset && 'border-primary bg-accent text-foreground'
              )}
            >
              {preset}
            </button>
          ))}
        </div>
        <Input
          {...inputField.props}
          value={input}
          onChange={(event) => onInputChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              onSubmit()
            }
          }}
          inputMode="numeric"
          placeholder={t('auto.components.LinearItemDrawer.fbb90300e2', 'Custom estimate')}
          className="h-8 text-sm"
        />
        {inputField.hint}
        <div className="flex items-center justify-between gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={() => onChange(null)}>
            {t('auto.components.LinearItemDrawer.ceeb8c6153', 'Clear')}
          </Button>
          <Button type="button" size="sm" onClick={onSubmit} disabled={pending}>
            {pending ? <LoaderCircle className="size-3.5 animate-spin" /> : null}
            {t('auto.components.LinearItemDrawer.b5675b0694', 'Save')}
          </Button>
        </div>
      </div>
    </PopoverContent>
  )
}

export function LinearLabelMenu({
  labels,
  selectedIds,
  checkIcon,
  onToggle
}: {
  labels: MetadataListState<LinearLabel>
  selectedIds: readonly string[]
  checkIcon: React.ReactNode
  onToggle: (labelId: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <PopoverContent className="popover-scroll-content scrollbar-sleek w-52 p-1" align="start">
      {labels.error ? (
        <div className="px-2 py-3 text-center text-[12px] text-destructive">{labels.error}</div>
      ) : labels.loading ? (
        <div className="flex items-center gap-2 px-2 py-3 text-[12px] text-muted-foreground">
          <LoaderCircle className="size-3 animate-spin" />
          {t('auto.components.LinearItemDrawer.cddd9b04a7', 'Loading labels')}
        </div>
      ) : labels.data.length > 0 ? (
        <div>
          {labels.data.map((label) => (
            <button
              key={label.id}
              type="button"
              onClick={() => onToggle(label.id)}
              className={LINEAR_EDIT_MENU_ITEM_WITH_ICON_CLASS}
            >
              <span
                className={cn(
                  'flex size-3.5 items-center justify-center rounded-sm border',
                  selectedIds.includes(label.id)
                    ? 'border-primary bg-primary text-primary-foreground'
                    : 'border-input'
                )}
              >
                {selectedIds.includes(label.id) && checkIcon}
              </span>
              <span
                className="inline-block size-2 rounded-full"
                style={{ backgroundColor: label.color }}
              />
              {label.name}
            </button>
          ))}
        </div>
      ) : (
        <div className="px-2 py-3 text-center text-[12px] text-muted-foreground">
          {t('auto.components.LinearItemDrawer.367f828482', 'No labels found')}
        </div>
      )}
    </PopoverContent>
  )
}
