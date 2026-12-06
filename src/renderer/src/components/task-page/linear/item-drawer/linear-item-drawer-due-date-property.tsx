import React, { useId, useRef, useState } from 'react'
import { Calendar, X } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/class-names'
import type { Translate } from '@/i18n/use-translate'
import { LinearEditChipAdornment } from './linear-item-drawer-edit-controls'

export function LinearItemDrawerDueDateProperty({
  localDueDate,
  dueDatePending,
  handleDueDateChange,
  rowClassName,
  iconClassName,
  t
}: {
  localDueDate: string | null | undefined
  dueDatePending: boolean
  handleDueDateChange: (value: string | null) => void
  rowClassName: string
  iconClassName: string
  t: Translate
}): React.JSX.Element {
  const [dueDateOpen, setDueDateOpen] = useState(false)
  const [dueDateDraft, setDueDateDraft] = useState<string | null>(null)
  const [draftDirty, setDraftDirty] = useState(false)
  const canceledRef = useRef(false)
  const dueDateInputId = useId()

  const resetDraft = (): void => {
    setDueDateDraft(null)
    setDraftDirty(false)
  }

  const commitDraft = (draft: string | null): void => {
    const nextValue = draft?.trim() || null
    resetDraft()
    if (nextValue !== (localDueDate ?? null)) {
      handleDueDateChange(nextValue)
    }
  }

  return (
    <div className="group/due relative flex items-center">
      <Popover
        open={dueDateOpen}
        onOpenChange={(nextOpen) => {
          if (nextOpen) {
            canceledRef.current = false
            setDueDateDraft(localDueDate ?? '')
            setDraftDirty(false)
          } else if (canceledRef.current) {
            canceledRef.current = false
            resetDraft()
          } else if (draftDirty && dueDateDraft !== null) {
            commitDraft(dueDateDraft)
          } else {
            resetDraft()
          }
          setDueDateOpen(nextOpen)
        }}
      >
        <PopoverTrigger asChild>
          <button
            type="button"
            disabled={dueDatePending}
            className={cn(rowClassName, localDueDate && 'pr-7')}
            aria-busy={dueDatePending}
          >
            <Calendar className={iconClassName} />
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
        <PopoverContent
          className="w-56"
          align="start"
          onEscapeKeyDown={(event) => {
            event.preventDefault()
            canceledRef.current = true
            resetDraft()
            setDueDateOpen(false)
          }}
        >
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
              value={dueDateDraft ?? localDueDate ?? ''}
              onChange={(event) => {
                setDueDateDraft(event.target.value)
                setDraftDirty(true)
              }}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.preventDefault()
                  canceledRef.current = true
                  resetDraft()
                  setDueDateOpen(false)
                  return
                }
                if (event.key === 'Enter') {
                  event.preventDefault()
                  setDueDateOpen(false)
                  if (draftDirty) {
                    commitDraft(dueDateDraft ?? localDueDate ?? '')
                  } else {
                    resetDraft()
                  }
                }
              }}
            />
            {localDueDate ? (
              <Button
                type="button"
                variant="ghost-muted"
                size="xs"
                className="w-full justify-start"
                onClick={() => {
                  canceledRef.current = true
                  resetDraft()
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
          disabled={dueDatePending}
          onClick={() => handleDueDateChange(null)}
          aria-label={t('auto.components.LinearItemDrawer.clearDueDate', 'Clear due date')}
          className="absolute right-1.5 flex size-5 cursor-pointer items-center justify-center rounded text-muted-foreground opacity-0 transition hover:bg-accent hover:text-foreground group-hover/due:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          <X className="size-3" />
        </button>
      ) : null}
    </div>
  )
}
