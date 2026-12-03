// The inbox toolbar, after Slack's: a select checkbox with All / None / Read / Unread, and the Unreads toggle.
// With rows picked it becomes the bulk bar: Mark read, Mark unread, Clear.
import React, { useEffect, useRef } from 'react'
import { Check, ChevronDown, CircleDot, MessageSquareDot, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ButtonGroup } from '@/components/ui/button-group'
import { Checkbox } from '@/components/ui/checkbox'
import { Toggle } from '@/components/ui/toggle'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'

export type ActivityInboxBulkAction = 'read' | 'unread' | 'clear'
export type ActivityInboxPickPreset = 'all' | 'none' | 'read' | 'unread'

export function ActivityInboxToolbar({
  pickedCount,
  pickableCount,
  readCount,
  pickedHasRead,
  pickedHasUnread,
  pickedHasClearable,
  unreadsOnly,
  onUnreadsOnlyChange,
  onPickAll,
  onPickPreset,
  onBulk
}: {
  pickedCount: number
  pickableCount: number
  /** Read rows among the pickable ones, for the menu's counts. */
  readCount: number
  pickedHasRead: boolean
  pickedHasUnread: boolean
  pickedHasClearable: boolean
  unreadsOnly: boolean
  onUnreadsOnlyChange: (on: boolean) => void
  /** The checkbox: picks every pickable row, or none once all are picked. */
  onPickAll: () => void
  onPickPreset: (preset: ActivityInboxPickPreset) => void
  onBulk: (action: ActivityInboxBulkAction) => void
}): React.JSX.Element {
  const t = useTranslate()
  const checked =
    pickedCount === 0 ? false : pickedCount >= pickableCount ? true : ('indeterminate' as const)
  const selectLabel = t('activityInbox.selectRows', 'Select rows')
  const selectRef = useRef<HTMLButtonElement>(null)
  const unreadsRef = useRef<HTMLButtonElement>(null)
  const refocusRef = useRef(false)
  // A bulk action ends picking and unmounts the bar's buttons. Once that renders, focus the checkbox, or the
  // Unreads toggle when clearing left nothing to pick and the checkbox is disabled.
  const runBulk = (action: ActivityInboxBulkAction): void => {
    refocusRef.current = true
    onBulk(action)
  }
  useEffect(() => {
    if (!refocusRef.current) {
      return
    }
    refocusRef.current = false
    const select = selectRef.current
    ;(select && !select.disabled ? select : unreadsRef.current)?.focus()
  })
  return (
    <div className="flex h-8 shrink-0 items-center gap-1.5 px-1.5 pb-1">
      <ButtonGroup className="h-6 shrink-0">
        <span className="inline-flex h-full items-center rounded-md border border-input px-1.5">
          <Checkbox
            ref={selectRef}
            checked={checked}
            disabled={pickableCount === 0}
            aria-label={selectLabel}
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
          </DropdownMenuContent>
        </DropdownMenu>
      </ButtonGroup>
      {pickedCount > 0 ? (
        <>
          <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
            {t('activityInbox.pickedCount', '{{count}} selected', { count: pickedCount })}
          </span>
          <BulkIconButton
            label={t('activityInbox.markRead', 'Mark as read')}
            disabled={!pickedHasUnread}
            onClick={() => runBulk('read')}
          >
            <Check className="size-3.5" />
          </BulkIconButton>
          <BulkIconButton
            label={t('activityInbox.markUnread', 'Mark as unread')}
            disabled={!pickedHasRead}
            onClick={() => runBulk('unread')}
          >
            <CircleDot className="size-3.5" />
          </BulkIconButton>
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={!pickedHasClearable}
            onClick={() => runBulk('clear')}
          >
            <X className="size-3" />
            {t('activityInbox.clear', 'Clear')}
          </Button>
        </>
      ) : (
        <Toggle
          ref={unreadsRef}
          variant="chip-filter"
          size="xs"
          pressed={unreadsOnly}
          onPressedChange={onUnreadsOnlyChange}
        >
          <MessageSquareDot className="size-3.5" />
          {t('activityInbox.unreads', 'Unreads')}
        </Toggle>
      )}
    </div>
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

function BulkIconButton({
  label,
  disabled,
  onClick,
  children
}: {
  label: string
  disabled: boolean
  onClick: () => void
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {/* Why a span: a disabled button fires no pointer events, so its tooltip would never show. */}
        <span className="inline-flex">
          <Button
            type="button"
            variant="outline"
            size="icon-xs"
            aria-label={label}
            disabled={disabled}
            onClick={onClick}
          >
            {children}
          </Button>
        </span>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
