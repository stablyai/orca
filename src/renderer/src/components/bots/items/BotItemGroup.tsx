// One folding group in a bot's Items list: five rows, then Show N more / Show fewer.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useLatestHandler } from '@/lib/use-latest-handler'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import {
  BOT_ITEM_GROUP_ROWS,
  botItemGroupNextStep,
  botItemGroupPageStep,
  BOT_ITEM_GROUPS_FOLDED_BY_DEFAULT,
  isBotItemUnseen,
  type BotItemGroupId
} from '../../../../../shared/bots/bot-item-groups'
import { botErrorMessage } from '../bot-presentation'
import { BotPanelSectionHeader } from '../BotPanelSection'
import { useBotPanelFold, type BotPanelFoldId } from '../use-bot-panel-fold'
import { BotNeedsYouSection, type BotNeedsYouAsks } from '../BotNeedsYouSection'
import { botNeedsYouCount } from '../../../../../shared/bots/bot-now'
import { shownRowCount } from '../../../../../shared/list-overflow'
import { BotItemRow, type BotItemRowAction } from './BotItemRow'
import { botItemGroupName } from '../../../../../shared/bots/bot-item-status-name'
import type { BotItemSnoozing } from './BotItemSnooze'
import { BotItemRowsWindow } from './BotItemRowsWindow'
import { useBotItemGroupBack } from './use-bot-item-group-back'
import type { BotItemsViewport } from './bot-items-viewport'
import type { ListOwner } from './bot-items-list-owner'
import type { BotItemsListProps } from './BotItemsList'

const foldId = (id: BotItemGroupId): BotPanelFoldId => `items-${id}`

const NO_ASKS: BotNeedsYouAsks = { needs: [], stoppedForSignIn: [], itemOf: () => null }

export function BotItemGroup({
  id,
  allClear,
  owner,
  groups,
  closedTotal,
  onMoreClosed,
  now,
  focusUid,
  selected,
  onSelect,
  onAction,
  snoozing,
  onCancelAll,
  staleReason,
  asks = NO_ASKS,
  offline = false,
  focusFallback,
  viewport
}: BotItemsListProps & {
  id: BotItemGroupId
  viewport: BotItemsViewport
  owner: ListOwner
  selected: ReadonlySet<string>
  onSelect: (item: BotItem, on: boolean, range: boolean) => void
  onAction: (item: BotItem, action: BotItemRowAction) => void
  snoozing: BotItemSnoozing
  onCancelAll: (() => Promise<void>) | null
  staleReason: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const items = groups[id]
  const fold = useBotPanelFold(owner.foldKey, foldId(id))
  const foldedByDefault = BOT_ITEM_GROUPS_FOLDED_BY_DEFAULT.has(id)
  const open = foldedByDefault ? !fold.open : fold.open
  // Back's row, taken as the list mounts: past the five shown rows, the group shows down to it.
  const [focusIndex] = useState(() =>
    focusUid ? items.findIndex((item) => item.uid === focusUid) : -1
  )
  const [shown, setShown] = useState(Math.max(BOT_ITEM_GROUP_ROWS, focusIndex + 1))
  // Bumped on collapse/Show fewer so an in-flight Closed page read cannot re-expand the group.
  const resetVersion = useRef(0)
  const resetShown = (): void => {
    resetVersion.current += 1
    setShown(BOT_ITEM_GROUP_ROWS)
  }
  const setOpen = (next: boolean): void => {
    if (!next) {
      resetShown()
    }
    fold.onOpenChange(foldedByDefault ? !next : next)
  }
  const prevOpen = useRef(open)
  useEffect(() => {
    if (prevOpen.current && !open) {
      resetVersion.current += 1
      setShown(BOT_ITEM_GROUP_ROWS)
    }
    prevOpen.current = open
  }, [open])
  // A group whose row count changes (folding, Show more, rows coming or going while open, appearing or
  // emptying) moves the groups below, even with the list's height unchanged (rows aging from one group
  // into another): they measure again before it's painted. A folded group's count changes nothing;
  // other height changes reach them through the list's resize, a frame later.
  const total = id === 'closed' ? Math.max(closedTotal, items.length) : items.length
  const listed = Math.min(items.length, shownRowCount(total, shown))
  const drawnRows = open ? (id === 'needs_you' ? items.length : listed) : -1
  const present = items.length > 0
  const hasAllClear = allClear != null
  useLayoutEffect(() => viewport.flush(), [drawnRows, present, hasAllClear, viewport])
  // Only an open window draws rows: a folded group, or Needs you, copies none.
  const shownItems = useMemo(
    () => (open && id !== 'needs_you' ? items.slice(0, listed) : []),
    [open, id, items, listed]
  )
  const section = useRef<HTMLElement | null>(null)
  const unfold = useLatestHandler(() => setOpen(true))
  const { backItem, backFocused, backRowRef } = useBotItemGroupBack({
    items,
    focusUid,
    focusIndex,
    shown: listed,
    open,
    unfold
  })
  const [confirming, setConfirming] = useState(false)
  const [reading, setReading] = useState(false)
  const needsYou = id === 'needs_you'
  // Needs you counts the rows it lists, asks first; runs a sign-in stopped are context, not counted.
  const count = needsYou ? botNeedsYouCount(asks.needs.length, items.length) : total
  // A group's Needs you also says what its bots need elsewhere, which its count leaves out.
  if (count === 0) {
    return null
  }
  const row = (item: BotItem, tabbable?: boolean): React.JSX.Element => (
    <BotItemRow
      key={item.uid}
      item={item}
      stale={id === 'stale'}
      snoozed={id === 'snoozed'}
      snoozing={snoozing}
      unseen={isBotItemUnseen(item, owner.seenOf(item))}
      selected={selected.has(item.uid)}
      selecting={selected.size > 0}
      now={now}
      onSelect={onSelect}
      onAction={onAction}
      face={owner.faces ? owner.botOf(item) : null}
      place={owner.placeOf(item)}
      person={owner.personOf(item)}
      // In a window, the window's slot is the list item and the Tab stop is chosen there.
      tabbable={tabbable}
      listItem={tabbable === undefined}
    />
  )
  const fresh =
    id === 'closed' ? items.filter((item) => isBotItemUnseen(item, owner.seenOf(item))) : []
  const more = total - listed
  const canShowFewer = listed > shownRowCount(total, BOT_ITEM_GROUP_ROWS)
  const showMore = async (): Promise<void> => {
    const version = resetVersion.current
    const next = botItemGroupNextStep({
      shown,
      step: botItemGroupPageStep(shown, items.length),
      loaded: items.length,
      total
    })
    if (next.read && onMoreClosed && id === 'closed') {
      setReading(true)
      await onMoreClosed().catch((error: unknown) => toast.error(botErrorMessage(error)))
      setReading(false)
    }
    if (resetVersion.current === version) {
      setShown(next.shown)
    }
  }
  return (
    <section ref={section} className="flex flex-col gap-0.5">
      <BotPanelSectionHeader
        title={botItemGroupName(id, t)}
        fold={{ open, onOpenChange: setOpen }}
        // Open, the rows count themselves; folded, nothing else says what it hides.
        summary={
          open ? null : (
            <>
              {count}
              {fresh.length > 0 ? (
                <span className="text-foreground">
                  {' · '}
                  {t('bots.items.group.new', '{{count}} new', { count: fresh.length })}
                </span>
              ) : null}
            </>
          )
        }
        actions={
          onCancelAll && items.length > 0 ? (
            <Button variant="ghost" size="xs" className="h-6" onClick={() => setConfirming(true)}>
              {t('bots.items.stale.cancelAll', 'Cancel all')}
            </Button>
          ) : null
        }
      />
      {confirming && onCancelAll ? (
        <div className="mx-1 my-1 flex flex-col gap-2 rounded-md border border-border bg-popover p-2.5 text-xs">
          <span className="font-medium text-foreground">
            {t('bots.items.stale.confirm', 'Cancel {{count}} stale items?', {
              count: items.length,
              defaultValue_one: 'Cancel {{count}} stale item?'
            })}
          </span>
          <span className="text-muted-foreground">
            {t(
              'bots.items.stale.confirmWhy',
              'Reason sent to the bot: “{{reason}}” Nothing is deleted.',
              {
                reason: staleReason
              }
            )}
          </span>
          <span className="flex justify-end gap-1">
            <Button variant="ghost" size="xs" onClick={() => setConfirming(false)}>
              {t('bots.items.cancel.keep', 'Keep')}
            </Button>
            <Button
              size="xs"
              onClick={() => {
                setConfirming(false)
                void onCancelAll()
              }}
            >
              {t('bots.items.cancel.confirmMany', 'Cancel {{count}}', { count: items.length })}
            </Button>
          </span>
        </div>
      ) : null}
      {open && needsYou ? (
        <div className="flex flex-col gap-0.5">
          <BotNeedsYouSection
            backRow={backItem ? { uid: backItem.uid, ref: backRowRef } : null}
            bot={owner.needBot}
            asks={asks}
            items={items}
            renderItem={row}
            revealUid={focusUid}
            offline={offline}
            focusFallback={focusFallback}
          />
        </div>
      ) : open ? (
        <>
          <BotItemRowsWindow
            items={shownItems}
            placed={owner.placed ?? null}
            viewport={viewport}
            label={botItemGroupName(id, t)}
            renderRow={row}
            backUid={backItem?.uid ?? null}
            onBackFocused={backFocused}
            disabled={offline}
          />
          {more > 0 || canShowFewer ? (
            <div className="flex flex-wrap items-center gap-x-1.5 self-start py-0.5 pl-8 pr-2 text-xs text-muted-foreground">
              {more > 0 ? (
                <button
                  type="button"
                  disabled={reading}
                  className="cursor-pointer rounded-sm hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-default disabled:opacity-50"
                  onClick={() => void showMore()}
                >
                  {t('bots.items.group.showMore', 'Show {{count}} more', { count: more })}
                </button>
              ) : null}
              {more > 0 && canShowFewer ? <span aria-hidden>·</span> : null}
              {canShowFewer ? (
                <button
                  type="button"
                  className="cursor-pointer rounded-sm hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  onClick={resetShown}
                >
                  {t('bots.items.group.showFewer', 'Show fewer')}
                </button>
              ) : null}
            </div>
          ) : null}
        </>
      ) : null}
    </section>
  )
}
