import { useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Collapse } from '@/components/ui/collapse'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { BotItemGroups } from '#shared/bots/bot-item-groups'
import type { BotItem } from '#shared/bots/items/bot-items'
import { botItemGroupName } from '#shared/bots/items/bot-item-status-name'
import {
  botItemBoardColumn,
  type BotItemBoardColumnId,
  type BotItemBoardFoldId
} from '#shared/bots/items/bot-item-board'
import { useBotItemGroupPaging } from '../items/list/BotItemGroupPaging'
import { BotBoardSearchOlder } from './BotBoardSearchOlder'

/** Cards a column shows before "Show N more". */
const COLUMN_CARDS = 20

export function BotBoardColumn({
  id,
  groups,
  searching,
  closedTotal,
  onReadClosed,
  renderCard
}: {
  id: BotItemBoardColumnId
  groups: BotItemGroups
  /** `groups` holds only what matches a search. */
  searching: boolean
  /** Closed items on the bots' computers, loaded or not. */
  closedTotal: number
  /** Reads the next page of closed items; null with none left. */
  onReadClosed: (() => Promise<unknown>) | null
  renderCard: (item: BotItem, fold: BotItemBoardFoldId | null) => React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const name = botItemGroupName(id, t)
  const closed = id === 'done'
  const all = botItemBoardColumn(groups, id)
  const loaded = closed ? groups.closed.length : all.items.length
  const readMore = closed && !searching ? onReadClosed : null
  const total = readMore ? Math.max(closedTotal, loaded) : loaded
  const { listed, moreReady, showMore } = useBotItemGroupPaging({
    initialShown: COLUMN_CARDS,
    loaded,
    total,
    onReadMore: readMore,
    folded: false,
    memoryKey: `bot-board:${id}`
  })
  const { items, folds } = closed
    ? botItemBoardColumn({ ...groups, closed: groups.closed.slice(0, listed) }, id)
    : { items: all.items.slice(0, listed), folds: all.folds }
  const more = total - listed
  return (
    <section
      aria-label={name}
      data-bot-board-column={id}
      className="flex min-h-0 min-w-[220px] flex-1 flex-col rounded-xl border border-border/60 bg-muted/30"
    >
      <header className="flex items-center gap-2 px-3 py-2">
        <h2 className="text-xs font-semibold text-muted-foreground">{name}</h2>
        <span className="ml-auto rounded-full bg-background px-1.5 text-[11px] tabular-nums text-muted-foreground">
          {all.items.length}
          {closed && onReadClosed ? '+' : null}
        </span>
      </header>
      <div className="scrollbar-sleek flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-2 pb-2">
        {items.length > 0 ? (
          <div role="list" aria-label={name} className="flex flex-col gap-2">
            {items.map((item) => renderCard(item, null))}
          </div>
        ) : folds.length === 0 ? (
          <p className="px-1 py-2 text-[11px] text-muted-foreground">
            {t('dashboardPopout.bucket.empty', 'None')}
          </p>
        ) : null}
        {folds.map((fold) => (
          <ColumnFold key={fold.id} id={fold.id} count={fold.items.length} searching={searching}>
            {fold.items.map((item) => renderCard(item, fold.id))}
          </ColumnFold>
        ))}
        {more > 0 ? (
          <Button
            variant="ghost-muted-inset"
            size="xs-compact"
            className="self-start"
            aria-disabled={!moreReady}
            onClick={showMore}
          >
            {t('bots.items.group.showMore', 'Show {{count}} more', { count: more })}
          </Button>
        ) : null}
        {closed && searching && onReadClosed ? <BotBoardSearchOlder onRead={onReadClosed} /> : null}
      </div>
    </section>
  )
}

function ColumnFold({
  id,
  count,
  searching,
  children
}: {
  id: BotItemBoardFoldId
  count: number
  searching: boolean
  children: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const [picked, setPicked] = useState(false)
  // A search shows its matches wherever they are.
  const open = picked || searching
  return (
    <div className="flex flex-col">
      <button
        type="button"
        aria-expanded={open}
        disabled={searching}
        onClick={() => setPicked(!picked)}
        className="flex h-6 items-center gap-1 self-start rounded-sm px-1 text-xs text-muted-foreground outline-none enabled:hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
      >
        <ChevronRight className={cn('size-3', open && 'rotate-90')} />
        {botItemGroupName(id, t)}
        <span className="tabular-nums">{count}</span>
      </button>
      <Collapse open={open}>
        <div role="list" aria-label={botItemGroupName(id, t)} className="flex flex-col gap-2 pt-1">
          {children}
        </div>
      </Collapse>
    </div>
  )
}
