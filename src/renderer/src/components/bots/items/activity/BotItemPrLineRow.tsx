// Which pull request an In progress item waits for, as one more line under its events.
import { useLayoutEffect, useMemo } from 'react'
import { cn } from '@/lib/class-names'
import { AgentStateDot } from '@/components/agent/status/AgentStateDot'
import { useTranslate } from '@/i18n/use-translate'
import type { BotItem } from '#shared/bots/items/bot-items'
import type { BotItemGitHubRow } from '#shared/bots/items/bot-item-link-rows'
import {
  botItemMayShowPrLine,
  botItemPrLine,
  botItemPrRows
} from '#shared/bots/items/bot-item-pr-line'
import { useBotItemLivePr } from '../links/use-bot-item-live-pr'
import { BOT_ITEM_RAIL_ICON, BOT_ITEM_RAIL_OVER, BOT_ITEM_RAIL_ROW } from './bot-item-activity-rail'

type LineProps = {
  item: BotItem
  /** Nothing stands above it for the rail to join. */
  first: boolean
  /** Whether there is a line, each time that changes: the entry above joins it. */
  onShown: (shown: boolean) => void
}

export function BotItemPrLineRow(props: LineProps): React.JSX.Element | null {
  const { links } = props.item
  const prs = useMemo(() => botItemPrRows(links), [links])
  return botItemMayShowPrLine(props.item) ? <NextPr {...props} left={prs} live={[]} /> : null
}

/** One component per pull request, as each takes its chip's own hook; after the last comes the line. */
function NextPr({
  left: [pr, ...left],
  live,
  ...props
}: LineProps & { left: BotItemGitHubRow[]; live: BotItemGitHubRow[] }): React.JSX.Element {
  return pr ? (
    <LivePr {...props} pr={pr} left={left} live={live} />
  ) : (
    <Line {...props} live={live} />
  )
}

function LivePr({
  pr,
  live,
  ...props
}: Parameters<typeof NextPr>[0] & { pr: BotItemGitHubRow }): React.JSX.Element {
  // Its chip does the loading.
  return <NextPr {...props} live={[...live, useBotItemLivePr(pr, false)]} />
}

function Line({
  item,
  live,
  first,
  onShown
}: LineProps & { live: BotItemGitHubRow[] }): React.JSX.Element | null {
  const t = useTranslate()
  const line = botItemPrLine(item, live, t)
  const shown = line !== null
  useLayoutEffect(() => {
    onShown(shown)
    return () => onShown(false)
  }, [shown, onShown])
  if (!shown) {
    return null
  }
  return (
    <div className={cn(!first && BOT_ITEM_RAIL_OVER)}>
      <div
        role="status"
        data-bot-item-pr-line=""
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
        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{line}</span>
      </div>
    </div>
  )
}
