import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Clock } from 'lucide-react'
import { toast } from 'sonner'
import {
  computeTabStripOverflowState,
  EMPTY_TAB_STRIP_OVERFLOW_STATE,
  sameTabStripOverflowState
} from '@/components/tab-bar/strip/tab-strip-scroll-metrics'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { getWheelScrollDeltaY } from '@/lib/wheel-scroll-delta'
import { useLatestHandler } from '@/lib/use-latest-handler'
import {
  boardColumnPage,
  projectBotItemsBoardColumns
} from '#shared/bots/items/bot-item-board-columns'
import { botItemGroupName, botItemStatusName } from '#shared/bots/items/bot-item-status-name'
import { isBotItemUnseen } from '#shared/bots/bot-item-groups'
import type { BotItem, BotItemStatus } from '#shared/bots/items/bot-items'
import type { BotItemsListRead } from '#shared/bots/items/bot-item-schema'
import { BotNeedsYouSection } from '../../needs-you/BotNeedsYouSection'
import { botErrorMessage } from '../../core/bot-presentation'
import { BotItemBoardCard } from './BotItemBoardCard'
import { BotItemStatusIcon } from '../status/BotItemStatusIcon'
import { BotItemsList } from './BotItemsList'
import { BotItemsViewToolbar, boardColor } from './BotItemsViewToolbar'
import { boardColumnRowCount } from './bot-items-view-state'
import { listOwner } from './bot-items-list-owner'
import { focusBotItemBackRow } from './bot-item-row-tab-stops'
import type { BotItemsViewMode } from './use-bot-items-view-mode'

// Some mouse drivers leave Shift+Wheel on the vertical axis. Plain wheel still scrolls Home.
function bindBoardWheel(node: HTMLDivElement) {
  const onWheel = (event: WheelEvent): void => {
    if (event.shiftKey && !event.ctrlKey && !event.deltaX && node.scrollWidth > node.clientWidth) {
      event.preventDefault()
      node.scrollLeft += getWheelScrollDeltaY(event, node.clientWidth)
    }
  }
  node.addEventListener('wheel', onWheel, { passive: false })
  return () => node.removeEventListener('wheel', onWheel)
}

function BoardScroller({ children }: { children: React.JSX.Element[] }): React.JSX.Element {
  const scroller = useRef<HTMLDivElement>(null)
  const [edges, setEdges] = useState(EMPTY_TAB_STRIP_OVERFLOW_STATE)
  useLayoutEffect(() => {
    const node = scroller.current!
    const measure = (): void => {
      const next = computeTabStripOverflowState(node)
      setEdges((current) => (sameTabStripOverflowState(current, next) ? current : next))
    }
    measure()
    const resize = new ResizeObserver(measure)
    resize.observe(node)
    const unbind = bindBoardWheel(node)
    node.addEventListener('scroll', measure, { passive: true })
    return () => {
      resize.disconnect()
      unbind()
      node.removeEventListener('scroll', measure)
    }
  }, [children.length])
  return (
    <div className="relative min-w-0">
      <div ref={scroller} className="scrollbar-sleek overflow-x-auto pb-2">
        <div className="grid grid-flow-col auto-cols-[minmax(160px,1fr)] items-start gap-2 @max-[520px]:auto-cols-[clamp(136px,calc(50cqw_-_24px),144px)]">
          {children}
        </div>
      </div>
      {edges.canScrollStart && (
        <div
          aria-hidden
          className="pointer-events-none absolute left-0 top-0 bottom-2 w-4 bg-linear-to-r from-sidebar to-transparent"
        />
      )}
      {edges.canScrollEnd && (
        <div
          aria-hidden
          className="pointer-events-none absolute right-0 top-0 bottom-2 w-4 bg-linear-to-l from-sidebar to-transparent"
        />
      )}
    </div>
  )
}

const EMPTY_COUNTS: Readonly<BotItemsListRead['counts']> = Object.freeze({})
const ALWAYS_EXPANDED = { open: true, onOpenChange: () => {} }

type BotItemsListProps = React.ComponentProps<typeof BotItemsList>

type ViewProps = BotItemsListProps & {
  showToolbar: boolean
  children?: React.ReactNode
  counts?: BotItemsListRead['counts']
  mode: BotItemsViewMode
  setMode: (mode: BotItemsViewMode) => void
}

export function BotItemsView({
  counts = EMPTY_COUNTS,
  showToolbar,
  mode,
  setMode,
  children,
  ...props
}: ViewProps): React.JSX.Element {
  const { groups, focusUid } = props
  const [backMode, setBackMode] = useState<BotItemsViewMode | null>(mode)
  if (backMode && mode !== backMode) {
    setBackMode(null)
  }
  const back = mode === backMode ? focusUid : null
  const { done, canceled } = counts
  const board = useMemo(
    () => projectBotItemsBoardColumns(groups, { done, canceled }),
    [groups, done, canceled]
  )
  const [snoozed, setSnoozed] = useState(() =>
    board.snoozedItems.some((item) => item.uid === focusUid)
  )
  return (
    <>
      {showToolbar && (
        <BotItemsViewToolbar
          mode={mode}
          setMode={setMode}
          board={board}
          snoozed={snoozed}
          onSnoozed={setSnoozed}
        />
      )}
      <fieldset className="contents" disabled={props.offline}>
        {mode === 'list' ? (
          <BotItemsList {...props} focusUid={back} />
        ) : (
          <BotItemsBoard {...props} focusUid={back} board={board} snoozed={snoozed} />
        )}
        {children}
      </fieldset>
    </>
  )
}

async function readMoreClosed(
  onMoreClosed: () => Promise<unknown>,
  setReading: (reading: boolean) => void
): Promise<void> {
  setReading(true)
  try {
    await onMoreClosed()
  } catch (error) {
    toast.error(botErrorMessage(error))
  } finally {
    setReading(false)
  }
}

function BotItemsBoard({
  board,
  snoozed,
  allClear,
  bot,
  groups,
  now,
  seenEventId,
  personMark,
  focusUid,
  onOpen,
  asks,
  offline,
  focusFallback,
  onMoreClosed
}: BotItemsListProps & {
  board: ReturnType<typeof projectBotItemsBoardColumns>
  snoozed: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const owner = listOwner(bot, seenEventId, personMark)
  const open = useLatestHandler(onOpen)
  const [expanded, setExpanded] = useState<Partial<Record<BotItemStatus, boolean>>>(() => {
    if (!focusUid) {
      return {}
    }
    const back = board.columns.find(
      ({ items, id }) =>
        (id === 'done' || id === 'canceled') &&
        items.findIndex((item) => item.uid === focusUid) >= 3
    )
    return back ? { [back.id]: true } : {}
  })
  const [reading, setReading] = useState(false)
  const stale = useMemo(() => new Set(groups.stale), [groups.stale])
  const backUid = useRef(focusUid)
  const focusBack = (node: HTMLDivElement | null): void => {
    if (node && backUid.current) {
      focusBotItemBackRow(node.querySelector(`[data-board-uid="${CSS.escape(backUid.current)}"]`))
      backUid.current = null
    }
  }
  const more = async (id: BotItemStatus, read: boolean): Promise<void> => {
    setExpanded((current) => ({ ...current, [id]: true }))
    if (read && onMoreClosed) {
      await readMoreClosed(onMoreClosed, setReading)
    }
  }
  const card = (item: BotItem): React.JSX.Element => (
    <BotItemBoardCard
      key={item.uid}
      bot={owner.botOf(item)}
      face={owner.faces}
      item={item}
      now={now}
      stale={stale.has(item)}
      unseen={isBotItemUnseen(item, owner.seenOf(item))}
      context={owner.placeOf(item) ?? owner.personOf(item)}
      onOpen={open}
    />
  )
  const columns = (
    <div ref={focusBack} className="flex min-w-0 shrink-0 flex-col gap-2">
      {snoozed && board.snoozedItems.length > 0 && (
        <div className="flex min-w-0 flex-col gap-1.5 rounded-lg border border-border/60 bg-muted/40 p-1.5 [--item-color:var(--muted-foreground)]">
          <h3 className="flex items-center gap-1.5 px-1 py-0.5 text-xs font-medium">
            <Clock className="size-3 text-muted-foreground" />
            {botItemGroupName('snoozed', t)}
            <span className="text-2xs tabular-nums text-muted-foreground">
              {board.snoozedItems.length}
            </span>
          </h3>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(160px,240px))] items-start gap-2">
            {board.snoozedItems.map(card)}
          </div>
        </div>
      )}
      <BoardScroller>
        {board.columns.map((column) => {
          const { id, items, total } = column
          const { shown, hiddenCount, read } = boardColumnPage(column, !!expanded[id])
          const needs = id === 'needs_you' ? asks : null
          const style: React.CSSProperties & { '--item-color': string } = {
            '--item-color': boardColor[id]
          }
          const count = boardColumnRowCount(total, needs)
          return (
            <section
              key={id}
              style={style}
              className="flex min-w-0 flex-col gap-1.5 rounded-lg border border-border/60 bg-muted/40 p-1.5"
            >
              <h3 className="flex min-w-0 items-center gap-1.5 px-1 py-0.5 text-xs font-medium">
                <BotItemStatusIcon status={id} />
                <span className="truncate">{botItemStatusName(id, t)}</span>
                <span className="ml-auto text-2xs tabular-nums text-muted-foreground">{count}</span>
              </h3>
              {needs && (
                <BotNeedsYouSection
                  bot={owner.needBot}
                  asks={needs}
                  expansion={ALWAYS_EXPANDED}
                  offline={offline}
                  focusFallback={focusFallback}
                />
              )}
              {count === 0 && (
                <p className="py-2 text-center text-2xs text-muted-foreground">
                  {id === 'needs_you'
                    ? t('bots.items.board.clear', 'Clear')
                    : id === 'working'
                      ? t('bots.items.board.idle', 'Idle')
                      : t('bots.items.board.none', 'None')}
                </p>
              )}
              {shown.map(card)}
              {hiddenCount > 0 && (
                <Button
                  variant="ghost-inset"
                  size="xs"
                  className="min-w-0"
                  disabled={read && (reading || !onMoreClosed)}
                  onClick={() => void more(id, read)}
                >
                  <span className="truncate">
                    {t('bots.items.group.showMore', 'Show {{count}} more', {
                      count: hiddenCount
                    })}
                  </span>
                </Button>
              )}
              {expanded[id] && items.length > 3 && (
                <Button
                  variant="ghost-inset"
                  size="xs"
                  onClick={() => setExpanded((current) => ({ ...current, [id]: false }))}
                >
                  {t('bots.items.board.less', 'Show less')}
                </Button>
              )}
            </section>
          )
        })}
      </BoardScroller>
    </div>
  )
  return (
    <>
      {allClear}
      {columns}
    </>
  )
}
