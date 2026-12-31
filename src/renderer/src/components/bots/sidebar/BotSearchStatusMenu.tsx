import type React from 'react'
import { ListFilter, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { BOT_SEARCH_STATUSES, type BotSearchStatus } from '#shared/bots/sidebar/bot-search-status'

const STATUS_LABELS: Record<BotSearchStatus, (t: Translate) => string> = {
  needsYou: (t) => t('sidebar.cardSlot.needsYou', 'Needs you'),
  working: (t) => t('sidebar.cardSlot.working', 'Working'),
  failed: (t) => t('workspace.activity.failed', 'Failed'),
  idle: (t) => t('bots.row.idle', 'Idle'),
  paused: (t) => t('bots.row.paused', 'Paused')
}

/** The search field's status filter; none picked shows every status. */
export function BotSearchStatusMenu({
  picked,
  onChange,
  focusRef
}: {
  picked: ReadonlySet<BotSearchStatus>
  onChange: (picked: ReadonlySet<BotSearchStatus>) => void
  focusRef: React.RefObject<HTMLInputElement | null>
}): React.JSX.Element {
  const t = useTranslate()
  const on = picked.size > 0
  const label = t('bots.search.filterStatus', 'Filter by status')
  const named = BOT_SEARCH_STATUSES.filter((status) => picked.has(status))
    .map((status) => STATUS_LABELS[status](t))
    .join(', ')
  const title = on ? `${label} · ${named}` : label
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost-muted"
              size="icon-xs"
              className="absolute top-1/2 right-2.5 size-6 -translate-y-1/2"
              aria-label={title}
            >
              <ListFilter className={cn('size-3.5', on && 'text-foreground')} />
              {on ? (
                <span
                  aria-hidden
                  className="absolute top-0.5 right-0.5 size-1.5 rounded-full bg-foreground"
                />
              ) : null}
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={6}>
          {title}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent
        align="end"
        // Back to the field, so typing, Down and Enter act on the filtered results.
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          focusRef.current?.focus()
        }}
      >
        {BOT_SEARCH_STATUSES.map((status) => (
          <DropdownMenuCheckboxItem
            key={status}
            checked={picked.has(status)}
            onSelect={(event) => event.preventDefault()}
            onCheckedChange={(checked) => {
              const next = new Set(picked)
              if (checked === true) {
                next.add(status)
              } else {
                next.delete(status)
              }
              onChange(next)
            }}
          >
            {STATUS_LABELS[status](t)}
          </DropdownMenuCheckboxItem>
        ))}
        {on ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => onChange(new Set())}>
              <X />
              {t('bots.items.filter.clearAll', 'Clear filters')}
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
