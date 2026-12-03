// An item's 4-level priority glyph and header picker: Urgent a destructive badge, High/Medium/Low
// ascending monochrome signal bars, and unset quiet dashes (shown only in the picker, never on rows).
import { useState } from 'react'
import { Check, ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  BOT_ITEM_PRIORITIES,
  botItemPriorityName,
  type BotItemPriority
} from '../../../../../shared/bots/bot-items'

function priorityBarCount(priority: Exclude<BotItemPriority, 'urgent'>): number {
  switch (priority) {
    case 'high':
      return 3
    case 'medium':
      return 2
    case 'low':
      return 1
  }
}

export function BotItemPriorityIcon({
  priority,
  className,
  labeled = false
}: {
  priority: BotItemPriority | null | undefined
  className?: string
  /** Announce and title the icon (used on list rows where no text label sits beside it). */
  labeled?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const label = botItemPriorityName(priority, t)
  const title = labeled ? label : undefined
  const srOnly = labeled ? (
    <span className="sr-only">
      {t('bots.items.priority.value', 'Priority: {{priority}}', { priority: label })}
    </span>
  ) : null

  if (priority === 'urgent') {
    return (
      <span
        title={title}
        aria-hidden={labeled ? undefined : true}
        className={cn(
          'inline-flex size-3.5 shrink-0 items-center justify-center rounded-[3px] bg-destructive text-destructive-foreground',
          className
        )}
      >
        <svg
          aria-hidden
          viewBox="0 0 16 16"
          className="size-3 text-destructive-foreground"
          fill="currentColor"
        >
          <rect x="7" y="3" width="2" height="6.25" rx="1" />
          <circle cx="8" cy="12" r="1.25" />
        </svg>
        {srOnly}
      </span>
    )
  }

  if (!priority) {
    return (
      <span
        title={title}
        aria-hidden={labeled ? undefined : true}
        className={cn(
          'inline-flex size-3.5 shrink-0 items-center justify-center text-muted-foreground/65',
          className
        )}
      >
        <svg aria-hidden viewBox="0 0 16 16" className="size-full text-current" fill="currentColor">
          <rect x="2" y="7.25" width="3" height="1.5" rx="0.75" />
          <rect x="6.5" y="7.25" width="3" height="1.5" rx="0.75" />
          <rect x="11" y="7.25" width="3" height="1.5" rx="0.75" />
        </svg>
        {srOnly}
      </span>
    )
  }

  const activeBars = priorityBarCount(priority)
  const tone =
    priority === 'high'
      ? 'text-foreground/85'
      : priority === 'medium'
        ? 'text-foreground/70'
        : 'text-muted-foreground'

  return (
    <span
      title={title}
      aria-hidden={labeled ? undefined : true}
      className={cn('inline-flex size-3.5 shrink-0 items-center justify-center', tone, className)}
    >
      <svg aria-hidden viewBox="0 0 16 16" className="size-full text-current" fill="currentColor">
        {[1, 2, 3].map((bar) => {
          const height = bar === 1 ? 4.5 : bar === 2 ? 8 : 11.5
          const x = bar === 1 ? 2 : bar === 2 ? 6.625 : 11.25
          return (
            <rect
              key={bar}
              x={x}
              y={14.5 - height}
              width="2.75"
              height={height}
              rx="0.8"
              opacity={bar <= activeBars ? 1 : 0.24}
            />
          )
        })}
      </svg>
      {srOnly}
    </span>
  )
}

export function BotItemPriorityMenu({
  priority,
  disabled,
  onPriority
}: {
  priority: BotItemPriority | null
  disabled: boolean
  onPriority: (next: BotItemPriority | null) => Promise<void> | void
}): React.JSX.Element {
  const t = useTranslate()
  const [pending, setPending] = useState(false)
  const pick = (next: BotItemPriority | null): void => {
    if (next === priority || pending) {
      return
    }
    setPending(true)
    void Promise.resolve(onPriority(next)).finally(() => setPending(false))
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="xs"
          data-bot-item-priority-trigger=""
          className={cn('shrink-0', !priority && 'text-muted-foreground')}
          disabled={disabled || pending}
          aria-label={t('bots.items.priority.value', 'Priority: {{priority}}', {
            priority: botItemPriorityName(priority, t)
          })}
        >
          <BotItemPriorityIcon priority={priority} />
          {priority ? botItemPriorityName(priority, t) : t('bots.items.field.priority', 'Priority')}
          <ChevronDown className="size-3 text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        {BOT_ITEM_PRIORITIES.map((level) => (
          <DropdownMenuItem key={level} disabled={priority === level} onSelect={() => pick(level)}>
            <span className="flex w-4 justify-center">
              <BotItemPriorityIcon priority={level} />
            </span>
            <span className="flex-1">{botItemPriorityName(level, t)}</span>
            {priority === level ? <Check className="size-3" /> : null}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled={priority === null} onSelect={() => pick(null)}>
          <span className="flex w-4 justify-center">
            <BotItemPriorityIcon priority={null} />
          </span>
          <span className="flex-1">{botItemPriorityName(null, t)}</span>
          {priority === null ? <Check className="size-3" /> : null}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
