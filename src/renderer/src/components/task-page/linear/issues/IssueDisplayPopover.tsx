import React, { useId } from 'react'
import { SlidersHorizontal } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import type { TaskPageComposerActionsModel } from '../../use-task-page-composer-actions'

export function LinearIssueDisplayPopover({
  model,
  showEmptyColumns,
  onToggleShowEmptyColumns
}: {
  model: TaskPageComposerActionsModel
  showEmptyColumns: boolean
  onToggleShowEmptyColumns: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const groupLabelId = useId()
  const orderLabelId = useId()
  const {
    linearViewOptions,
    linearGroupOptions,
    linearOrderOptions,
    linearDisplayPropertyOptions,
    linearViewMode,
    setLinearViewMode,
    linearGroupBy,
    setLinearGroupBy,
    linearOrderBy,
    setLinearOrderBy,
    effectiveLinearDisplayProperties,
    toggleLinearDisplayProperty
  } = model

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="outline" size="xs">
          <SlidersHorizontal className="size-3.5" />
          <span>{t('auto.components.TaskPage.linearDisplayButton', 'Display')}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72">
        <div className="space-y-3 p-3 text-xs">
          {/* Linear-style side-by-side List / Board segmented cards */}
          <div
            role="radiogroup"
            aria-label={t('auto.components.TaskPage.d47248df4d', 'Linear view mode')}
            className="grid grid-cols-2 gap-1.5"
          >
            {linearViewOptions.map(({ id, label, Icon }) => {
              const active = linearViewMode === id
              return (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => setLinearViewMode(id)}
                  className={cn(
                    'flex cursor-pointer flex-col items-center justify-center gap-1 rounded-md border px-3 py-2 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
                    active
                      ? 'border-ring/50 bg-accent text-accent-foreground'
                      : 'border-border/60 bg-transparent text-muted-foreground hover:bg-accent/50 hover:text-foreground'
                  )}
                >
                  <Icon className="size-4" />
                  <span>{label}</span>
                </button>
              )
            })}
          </div>

          <div className="space-y-2 border-t border-border/60 pt-3">
            <div className="flex items-center justify-between gap-3">
              <span id={groupLabelId} className="text-muted-foreground">
                {linearViewMode === 'board'
                  ? t('auto.components.TaskPage.linearColumnsLabel', 'Columns')
                  : t('auto.components.TaskPage.5659da12fc', 'Grouping')}
              </span>
              <Select
                value={linearGroupBy}
                onValueChange={(value) => {
                  const match = linearGroupOptions.find((option) => option.id === value)
                  if (match) {
                    setLinearGroupBy(match.id)
                  }
                }}
              >
                <SelectTrigger aria-labelledby={groupLabelId} className="h-7 w-36">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {linearGroupOptions.map((option) => (
                    <SelectItem key={option.id} value={option.id}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="flex items-center justify-between gap-3">
              <span id={orderLabelId} className="text-muted-foreground">
                {t('auto.components.TaskPage.5d2d835467', 'Ordering')}
              </span>
              <Select
                value={linearOrderBy}
                onValueChange={(value) => {
                  const match = linearOrderOptions.find((option) => option.id === value)
                  if (match) {
                    setLinearOrderBy(match.id)
                  }
                }}
              >
                <SelectTrigger aria-labelledby={orderLabelId} className="h-7 w-36">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {linearOrderOptions.map((option) => (
                    <SelectItem key={option.id} value={option.id}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {linearViewMode === 'board' ? (
              <label className="flex cursor-pointer items-center justify-between gap-3 pt-1">
                <span className="text-muted-foreground">
                  {t('auto.components.TaskPage.linearShowEmptyColumns', 'Show empty columns')}
                </span>
                <input
                  type="checkbox"
                  checked={showEmptyColumns}
                  onChange={onToggleShowEmptyColumns}
                  className="size-3.5 cursor-pointer accent-primary"
                />
              </label>
            ) : null}
          </div>

          {/* Linear-style wrap of toggleable Display property pills */}
          <div className="space-y-2 border-t border-border/60 pt-3">
            <div className="text-2xs font-medium text-muted-foreground">
              {t('auto.components.TaskPage.a26a48252e', 'Display properties')}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {linearDisplayPropertyOptions.map((property) => {
                const active = effectiveLinearDisplayProperties.has(property.id)
                const controlledByGrouping =
                  (linearGroupBy === 'status' && property.id === 'state') ||
                  (linearGroupBy === 'priority' && property.id === 'priority') ||
                  (linearGroupBy === 'assignee' && property.id === 'assignee') ||
                  (linearGroupBy === 'team' && property.id === 'team')
                return (
                  <button
                    key={property.id}
                    type="button"
                    disabled={controlledByGrouping}
                    aria-pressed={active}
                    title={
                      controlledByGrouping
                        ? t(
                            'auto.components.TaskPage.linearPropertyControlledByGrouping',
                            'Controlled by the current grouping'
                          )
                        : undefined
                    }
                    onClick={() => toggleLinearDisplayProperty(property.id)}
                    className={cn(
                      'cursor-pointer rounded-md border px-2 py-1 text-2xs font-medium transition focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-45',
                      active
                        ? 'border-ring/50 bg-accent text-accent-foreground'
                        : 'border-border/60 bg-transparent text-muted-foreground hover:bg-accent/40 hover:text-foreground'
                    )}
                  >
                    {property.label}
                  </button>
                )
              })}
            </div>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  )
}
