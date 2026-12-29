import { ChevronLeft, ChevronRight, CircleDashed, Columns2 } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { AgentWorkingSpinner } from '@/components/agent/status/AgentWorkingSpinner'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { BotPreviewSignal } from '../../../../../../shared/bots/sidebar/bot-collapsed-preview'

export function BotPreviewEdge({
  direction,
  signals,
  onPage
}: {
  direction: -1 | 1
  /** The faces hidden past this edge; a quiet pin can come before an unread or working bot. */
  signals: readonly BotPreviewSignal[]
  onPage: (direction: -1 | 1, keyboard: boolean) => void
}) {
  const t = useTranslate()
  const count = signals.length
  if (count === 0) {
    return null
  }
  const attention = signals.filter((signal) => signal === 'attention').length
  const signal =
    (['attention', 'unread', 'working'] as const).find((s) => signals.includes(s)) ?? null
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
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={accessibleLabel}
          className={cn(
            'pointer-events-auto absolute inset-y-0 z-30 grid w-3 cursor-pointer place-items-center from-worktree-sidebar to-transparent text-worktree-sidebar-foreground/85 outline-none hover:text-worktree-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-worktree-sidebar-ring',
            direction === -1 ? 'left-0 bg-linear-to-r' : 'right-0 bg-linear-to-l'
          )}
          onClick={(event) => onPage(direction, event.detail === 0)}
        >
          <Chevron aria-hidden className="size-2.5" />
          <BotPreviewEdgePip signal={signal} />
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{accessibleLabel}</TooltipContent>
    </Tooltip>
  )
}

export function BotPreviewSplitMark({ workspaceId }: { workspaceId: string }) {
  return (
    <span
      aria-hidden="true"
      data-workspace-chat-split-visible={workspaceId}
      className="pointer-events-none absolute -top-1 -left-1 z-10 grid size-3 place-items-center rounded-full bg-sidebar-foreground text-sidebar"
    >
      <Columns2 className="size-2.5" />
    </span>
  )
}

/** Spinning outer border around a working folded bot face, matching the attention ring's geometry. */
export function BotPreviewWorkingRing() {
  return (
    <AgentWorkingSpinner
      className="pointer-events-none absolute -inset-[1.5px]"
      ringClassName="border-[1.5px] motion-reduce:border-dashed"
    />
  )
}

function BotPreviewEdgePip({ signal }: { signal: BotPreviewSignal }) {
  if (signal !== 'working') {
    return null
  }
  return (
    <span
      aria-hidden="true"
      className="pointer-events-none absolute right-0 -bottom-1 z-10 flex size-3 items-center justify-center rounded-full bg-worktree-sidebar"
    >
      <CircleDashed aria-hidden className="size-2.5 text-agent-working" />
    </span>
  )
}
