import { ChevronLeft, ChevronRight, CircleDashed } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { AgentWorkingSpinner } from '@/components/agent/status/AgentWorkingSpinner'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { BotPreviewSignal } from '../../../../shared/bots/bot-collapsed-preview'

export function BotPreviewEdge({
  direction,
  count,
  attention,
  signal,
  onPage
}: {
  direction: -1 | 1
  count: number
  attention: number
  signal: BotPreviewSignal
  onPage: (direction: -1 | 1, keyboard: boolean) => void
}) {
  const t = useTranslate()
  if (count === 0) {
    return null
  }
  const action =
    direction === -1
      ? t('bots.section.scrollLeft', 'Scroll left · {{amount}} hidden', { amount: count })
      : t('bots.section.scrollRight', 'Scroll right · {{amount}} hidden', { amount: count })
  const hint = attention
    ? t('bots.connectors.needYou', '{{count}} need you', {
        count: attention,
        defaultValue_one: '{{count}} needs you'
      })
    : signal === 'unread'
      ? t('bots.chats.unread', 'Unread')
      : signal === 'working'
        ? t('sidebar.cardSlot.working', 'Working')
        : null
  const accessibleLabel = hint ? `${action} · ${hint}` : action
  const Chevron = direction === -1 ? ChevronLeft : ChevronRight
  return (
    <span
      className={cn(
        'pointer-events-auto absolute inset-y-0 z-30 grid w-6.5 place-items-center bg-worktree-sidebar',
        direction === -1 ? 'left-0' : 'right-0'
      )}
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost-muted-inset"
            size="icon-xs"
            aria-label={accessibleLabel}
            className="relative"
            onClick={(event) => onPage(direction, event.detail === 0)}
          >
            <Chevron aria-hidden className="size-3.5" />
            <BotPreviewPip signal={signal} onEdge />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom">{accessibleLabel}</TooltipContent>
      </Tooltip>
    </span>
  )
}

export function BotPreviewPip({
  signal,
  onEdge = false
}: {
  signal: BotPreviewSignal
  onEdge?: boolean
}) {
  // Only working draws a pip; attention uses the face's ring and unread stays in labels/ordering.
  if (signal !== 'working') {
    return null
  }
  return (
    <span
      aria-hidden="true"
      className={cn(
        'pointer-events-none absolute z-10 flex size-3 items-center justify-center rounded-full',
        onEdge ? 'right-0 -bottom-1 bg-worktree-sidebar' : '-right-1 -bottom-1 bg-sidebar'
      )}
    >
      {onEdge ? (
        <CircleDashed aria-hidden className="size-2.5 text-agent-working" />
      ) : (
        <AgentWorkingSpinner size={10} />
      )}
    </span>
  )
}
