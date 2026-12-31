import React from 'react'
import { Check, ListX } from 'lucide-react'
import { MarkUnreadIcon } from '@/components/icons/MarkUnreadIcon'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'

export type ActivityInboxBulkAction = 'read' | 'unread' | 'clear'

export function ActivityInboxBulkActions({
  pickedCount,
  pickedHasRead,
  pickedHasUnread,
  pickedHasClearable,
  onBulk
}: {
  pickedCount: number
  pickedHasRead: boolean
  pickedHasUnread: boolean
  pickedHasClearable: boolean
  onBulk: (action: ActivityInboxBulkAction) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      {/* Below 252px the longest translation would cut its trailing number, so only the number shows. */}
      <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
        <span className="@max-[252px]:sr-only">
          {t('activityInbox.pickedCount', '{{count}} selected', { count: pickedCount })}
        </span>
        <span className="hidden tabular-nums @max-[252px]:inline" aria-hidden="true">
          {pickedCount}
        </span>
      </span>
      <BulkIconButton
        label={t('activityInbox.markRead', 'Mark as read')}
        disabled={!pickedHasUnread}
        onClick={() => onBulk('read')}
      >
        <Check className="size-3" />
      </BulkIconButton>
      <BulkIconButton
        label={t('activityInbox.markUnread', 'Mark as unread')}
        disabled={!pickedHasRead}
        onClick={() => onBulk('unread')}
      >
        <MarkUnreadIcon className="size-3" />
      </BulkIconButton>
      <BulkIconButton
        label={t('activityInbox.clear', 'Clear')}
        disabled={!pickedHasClearable}
        onClick={() => onBulk('clear')}
      >
        <ListX className="size-3" />
      </BulkIconButton>
    </>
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
        <span className="inline-flex shrink-0">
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
