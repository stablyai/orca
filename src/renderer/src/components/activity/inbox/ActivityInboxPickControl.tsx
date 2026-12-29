import React from 'react'
import { ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ButtonGroup } from '@/components/ui/button-group'
import { Checkbox } from '@/components/ui/checkbox'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'

export type ActivityInboxPickPreset = 'all' | 'none' | 'read' | 'unread'

/** The select checkbox and its All / None / Read / Unread menu. */
export function ActivityInboxPickControl({
  selectRef,
  pickedCount,
  pickableCount,
  readCount,
  readPresets,
  onPickAll,
  onPickPreset
}: {
  selectRef: React.RefObject<HTMLButtonElement | null>
  pickedCount: number
  pickableCount: number
  readCount: number
  readPresets: boolean
  onPickAll: () => void
  onPickPreset: (preset: ActivityInboxPickPreset) => void
}): React.JSX.Element {
  const t = useTranslate()
  const checked =
    pickedCount === 0 ? false : pickedCount >= pickableCount ? true : ('indeterminate' as const)
  return (
    <ButtonGroup className="h-6 shrink-0">
      <span className="inline-flex h-full items-center rounded-md border border-border bg-background px-1.5 shadow-xs dark:border-input dark:bg-input/30">
        <Checkbox
          ref={selectRef}
          checked={checked}
          disabled={pickableCount === 0}
          aria-label={t('activityInbox.selectRows', 'Select rows')}
          onClick={(event) => {
            event.preventDefault()
            onPickAll()
          }}
        />
      </span>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="icon-xs"
            className="w-5"
            aria-label={t('activityInbox.selectMenu', 'Select by')}
          >
            <ChevronDown className="size-3" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="min-w-40">
          <PresetItem
            label={t('activityInbox.pickAll', 'All')}
            count={pickableCount}
            onSelect={() => onPickPreset('all')}
          />
          <PresetItem
            label={t('activityInbox.pickNone', 'None')}
            disabled={pickedCount === 0}
            onSelect={() => onPickPreset('none')}
          />
          {readPresets ? (
            <>
              <DropdownMenuSeparator />
              <PresetItem
                label={t('activityInbox.pickRead', 'Read')}
                count={readCount}
                onSelect={() => onPickPreset('read')}
              />
              <PresetItem
                label={t('activityInbox.pickUnread', 'Unread')}
                count={pickableCount - readCount}
                onSelect={() => onPickPreset('unread')}
              />
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
    </ButtonGroup>
  )
}

function PresetItem({
  label,
  count,
  disabled,
  onSelect
}: {
  label: string
  count?: number
  disabled?: boolean
  onSelect: () => void
}): React.JSX.Element {
  return (
    <DropdownMenuItem disabled={disabled ?? count === 0} onSelect={onSelect}>
      {label}
      {count === undefined ? null : (
        <span className="ml-auto text-xs tabular-nums text-muted-foreground">{count}</span>
      )}
    </DropdownMenuItem>
  )
}
