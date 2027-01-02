// What an In progress item waits for, as one more line under its events.
import { cn } from '@/lib/class-names'
import { AgentStateDot } from '@/components/agent/status/AgentStateDot'
import { useTranslate } from '@/i18n/use-translate'
import type { BotItemNow } from '#shared/bots/items/bot-items'
import { botItemNowText } from '#shared/bots/items/bot-item-now'
import { BOT_ITEM_RAIL_ICON, BOT_ITEM_RAIL_OVER, BOT_ITEM_RAIL_ROW } from './bot-item-activity-rail'

export function BotItemNowRow({
  now,
  first
}: {
  now: BotItemNow | undefined
  /** Nothing stands above it for the rail to join. */
  first: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  if (!now) {
    return null
  }
  return (
    <div className={cn(!first && BOT_ITEM_RAIL_OVER)}>
      <div
        role="status"
        data-bot-item-now=""
        className={cn(
          'relative flex min-w-0 items-start gap-x-2 px-4 py-1 text-[13px] leading-5 text-muted-foreground',
          BOT_ITEM_RAIL_ROW
        )}
      >
        <span
          className={cn(
            'flex h-5 w-5 shrink-0 items-center justify-center bg-[var(--bot-item-surface,var(--sidebar))]',
            BOT_ITEM_RAIL_ICON
          )}
        >
          <AgentStateDot state="idle" size="md" title={null} />
        </span>
        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{botItemNowText(now, t)}</span>
      </div>
    </div>
  )
}
