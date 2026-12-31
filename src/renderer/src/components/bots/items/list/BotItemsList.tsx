// A bot's items in groups: Needs you (led by Orca's asks) and In progress open; Planned, Snoozed, Stale
// and Closed folded. Each shows five rows, then Show N more or, open, Show fewer. Checked rows get the
// floating pill; Stale's header cancels them all. Asks have no checkbox, so selection and ranges never reach them.
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Collapse } from '@/components/ui/collapse'
import { useTranslate } from '@/i18n/use-translate'
import { useLatestHandler } from '@/lib/use-latest-handler'
import type { Bot } from '#shared/bot-types'
import { formatBotItemNumber, type BotItem, type BotItemStatus } from '#shared/bots/items/bot-items'
import type { BotItemSearchMatch } from '#shared/bots/items/bot-items-search'
import {
  BOT_ITEM_GROUP_IDS,
  BOT_ITEM_GROUP_ROWS,
  BOT_ITEM_GROUPS_FOLDED_BY_DEFAULT,
  isBotItemUnseen,
  type BotItemGroupId,
  type BotItemGroups
} from '#shared/bots/bot-item-groups'
import { botErrorMessage } from '../../core/bot-presentation'
import { BotPanelSectionHeader } from '../../panel/BotPanelSection'
import { useBotPanelFold, type BotPanelFoldId } from '@/lib/bots/panel/use-bot-panel-fold'
import { BotNeedsYouSection, type BotNeedsYouAsks } from '../../needs-you/BotNeedsYouSection'
import { botNeedsYouCount } from '#shared/bots/needs-you/bot-now'
import { shownRowCount } from '#shared/list-overflow'
import { BotItemRow, type BotItemRowAction } from './BotItemRow'
import { useBotItemStatusNotes } from '../status/BotItemStatusNoteDialog'
import { BotItemSelectionPill } from './BotItemSelectionPill'
import { botItemGroupName } from '#shared/bots/items/bot-item-status-name'
import { botItemsByBot, setBotItemsStatus } from './use-bot-items'
import { useBotItemSnoozing, type BotItemSnoozing } from '../status/BotItemSnooze'
import { BotItemRowsWindow } from './BotItemRowsWindow'
import {
  BotItemStaleCancelConfirm,
  useStaleCancellation
} from '../status/BotItemStaleCancelConfirm'
import { useBotItemGroupBack } from './use-bot-item-group-back'
import { BotItemGroupPaging, useBotItemGroupPaging } from './BotItemGroupPaging'
import { useEmptySearchGroupFocus } from './use-bot-item-row-focus-recovery'
import {
  BOT_ITEMS_SCROLLER_ATTR,
  useBotItemsViewport,
  type BotItemsViewport
} from './bot-items-viewport'
import { listOwner, type BotItemsListMembers, type ListOwner } from './bot-items-list-owner'

const foldId = (id: BotItemGroupId): BotPanelFoldId => `items-${id}`
const itemUid = (item: BotItem): string => item.uid

type BotItemsListProps = {
  /** Status above the list, whose presence changes every windowed group’s offset. */
  allClear?: React.JSX.Element | null
  /** The bot whose items these are, or a group's members. */
  bot: Bot | BotItemsListMembers
  groups: BotItemGroups
  /** Tells this list from the owner's others (another person's, a group's Everywhere). */
  listKey?: string
  /** A group's row key includes the member that supplied the item. */
  rowKey?: (item: BotItem) => string
  cancellationScope?: string
  /** One bot's seen mark; a group's list reads its members'. */
  seenEventId: string
  /** Closed items on the host, past what is loaded; Show more reads them. */
  closedTotal: number
  onMoreClosed: (() => Promise<unknown>) | null
  staleDays: number | null
  now: number
  /** The row to focus as the list shows (Back from its item): unfolded, shown and scrolled to. */
  focusUid?: string | null
  onOpen: (item: BotItem) => void
  /** Orca's asks, leading Needs you; they show whatever the item read says. */
  asks?: BotNeedsYouAsks
  /** The host is offline: Needs you shows every row, its footer being off with the panel. */
  offline?: boolean
  /** Takes focus when a focused Needs you row leaves and no other row has a control. */
  focusFallback?: React.RefObject<HTMLElement | null>
  /** The panel's scroller, which a long group windows its rows against. */
  scroller?: React.RefObject<HTMLDivElement | null>
  /** Each row's person before its age (`botItemPersonMark`): the list shows everyone's. */
  personMark?: ((item: BotItem) => string | null) | null
  /** Active search matches keyed by row; null when not searching. */
  searchMatches?: ReadonlyMap<string, BotItemSearchMatch> | null
  /** First visible search match: quietly highlighted while the search field has focus. */
  enterTargetUid?: string | null
  /** Full pre-search items, so `--bot-item-number-chars` stays stable while filtering. */
  numberItems?: readonly BotItem[]
}

const NO_ASKS: BotNeedsYouAsks = { needs: [], stoppedForSignIn: [], itemOf: () => null }

export function BotItemsList(props: BotItemsListProps): React.JSX.Element {
  const { groups, onOpen, scroller: panelScroller, rowKey = itemUid } = props
  const owner = listOwner(props.bot, props.seenEventId, props.personMark)
  const { botOf } = owner
  const t = useTranslate()
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [anchor, setAnchor] = useState<string | null>(null)
  const ordered = useMemo(() => BOT_ITEM_GROUP_IDS.flatMap((id) => groups[id]), [groups])
  // Every row's number column fits the widest number, so titles start in one column at #100 too.
  const numberSource = props.numberItems ?? ordered
  const numberColumn = useMemo(
    (): React.CSSProperties & { '--bot-item-number-chars': number } => ({
      '--bot-item-number-chars': numberSource.reduce(
        (widest, item) => Math.max(widest, formatBotItemNumber(item.number).length),
        0
      )
    }),
    [numberSource]
  )
  const selectedItems = useMemo(
    () => (selected.size ? ordered.filter((item) => selected.has(rowKey(item))) : []),
    [ordered, selected, rowKey]
  )
  const snoozing = useBotItemSnoozing(botOf, () => setSelected(new Set()))
  // The scroller and this list, attached as the list mounts (before it's painted): the scroller by its
  // mark, since its own ref is set only after this list's effects. Nothing renders again for it.
  const listRef = useRef<HTMLDivElement | null>(null)
  const viewport = useBotItemsViewport()
  useLayoutEffect(() => {
    const list = listRef.current
    viewport.attach(
      panelScroller?.current ?? list?.closest<HTMLElement>(`[${BOT_ITEMS_SCROLLER_ATTR}]`) ?? null,
      list
    )
    viewport.flush()
    return () => viewport.attach(null, null)
  }, [viewport, panelScroller])

  // What each group lists, so a range takes no item behind a fold or Show more.
  const shownByGroup = useRef(new Map<BotItemGroupId, readonly BotItem[]>())
  const select = useLatestHandler((item: BotItem, on: boolean, range: boolean): void => {
    const key = rowKey(item)
    const shown = BOT_ITEM_GROUP_IDS.flatMap((id) => shownByGroup.current.get(id) ?? [])
    const from = anchor ? shown.findIndex((entry) => rowKey(entry) === anchor) : -1
    const to = shown.findIndex((entry) => rowKey(entry) === key)
    const keys =
      range && from !== -1 && to !== -1
        ? shown.slice(Math.min(from, to), Math.max(from, to) + 1).map(rowKey)
        : [key]
    setSelected((current) => {
      const next = new Set(current)
      keys.forEach((entry) => (on ? next.add(entry) : next.delete(entry)))
      return next
    })
    setAnchor(key)
  })

  const move = async (items: readonly BotItem[], to: BotItemStatus, reason?: string) => {
    try {
      await Promise.all(
        botItemsByBot(items, botOf).map(([ref, mine]) =>
          setBotItemsStatus(
            ref,
            mine.map((item) => item.uid),
            to,
            reason
          )
        )
      )
      setSelected(new Set())
    } catch (error) {
      toast.error(botErrorMessage(error))
    }
  }

  const notes = useBotItemStatusNotes((items, to, note) => void move(items, to, note))

  const act = useLatestHandler((item: BotItem, action: BotItemRowAction): void => {
    if (action.kind === 'open') {
      onOpen(item)
    } else {
      void move([item], action.kind === 'done' ? 'done' : 'canceled')
    }
  })

  const staleReason =
    props.staleDays === null
      ? ''
      : t('bots.items.stale.reason', 'No activity for {{count}} days.', { count: props.staleDays })
  const enterTargetUid = props.offline ? null : (props.enterTargetUid ?? null)
  const list = (
    <div
      ref={listRef}
      className="flex flex-col gap-2"
      style={numberColumn}
      // The menus and dialogs inside bubble here through their portals; one that took this Escape prevented it.
      onKeyDown={(event) =>
        event.key === 'Escape' && !event.defaultPrevented && setSelected(new Set())
      }
    >
      {BOT_ITEM_GROUP_IDS.map((id) => (
        <BotItemGroup
          key={id}
          id={id}
          {...props}
          owner={owner}
          selected={selected}
          onSelect={select}
          onAction={act}
          snoozing={snoozing}
          viewport={viewport}
          listRef={listRef}
          shownByGroup={shownByGroup}
          enterTargetUid={enterTargetUid}
          onCancelAll={id === 'stale' ? () => move(groups.stale, 'canceled', staleReason) : null}
          staleReason={staleReason}
        />
      ))}
      {selectedItems.length > 0 ? (
        <BotItemSelectionPill
          items={selectedItems}
          snoozing={snoozing}
          botOf={botOf}
          onMove={(to) => notes.move(selectedItems, to)}
          onClear={() => setSelected(new Set())}
        />
      ) : null}
      {notes.dialog}
      {snoozing.dialog}
    </div>
  )
  return (
    <>
      {props.allClear}
      {list}
    </>
  )
}

function BotItemGroup({
  id,
  allClear,
  owner,
  groups,
  listKey,
  rowKey: groupRowKey,
  cancellationScope,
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
  viewport,
  listRef,
  shownByGroup,
  searchMatches = null,
  enterTargetUid = null
}: BotItemsListProps & {
  id: BotItemGroupId
  viewport: BotItemsViewport
  listRef: React.RefObject<HTMLDivElement | null>
  shownByGroup: React.RefObject<Map<BotItemGroupId, readonly BotItem[]>>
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
  const rowKey = groupRowKey ?? itemUid
  const searching = searchMatches !== null
  const needsYou = id === 'needs_you'
  const useNeedsYouSection = needsYou && !searching
  const fold = useBotPanelFold(owner.foldKey, foldId(id))
  const foldedByDefault = BOT_ITEM_GROUPS_FOLDED_BY_DEFAULT.has(id)
  const savedOpen = foldedByDefault ? !fold.open : fold.open
  const open = searching || savedOpen
  const setOpen = (next: boolean): void => fold.onOpenChange(foldedByDefault ? !next : next)
  const closed = id === 'closed'
  // Back's row, taken as the list mounts: past the five shown rows, the group shows down to it.
  const [focusIndex] = useState(() =>
    focusUid ? items.findIndex((item) => rowKey(item) === focusUid) : -1
  )
  const total = !searching && closed ? Math.max(closedTotal, items.length) : items.length
  // Needs you counts the rows it lists, asks first; runs a sign-in stopped are context, not counted.
  const activeAsks = searching ? NO_ASKS : asks
  const count = needsYou ? botNeedsYouCount(activeAsks.needs.length, items.length) : total
  const askRows = needsYou ? activeAsks.needs.length + activeAsks.stoppedForSignIn.length : 0
  const revealTo = focusIndex < 0 ? 0 : askRows + focusIndex + 1
  const {
    listed: pagedCount,
    expanded,
    moreReady,
    showMore,
    setExpanded
  } = useBotItemGroupPaging({
    initialShown: Math.max(BOT_ITEM_GROUP_ROWS, revealTo),
    loaded: items.length,
    total,
    onReadMore: !searching && closed ? onMoreClosed : null,
    folded: (closed && !savedOpen) || (useNeedsYouSection && (!open || count === 0)),
    memoryKey: `${listKey ?? owner.foldKey}:${id}`
  })
  // A group whose row count changes (folding, Show more, rows coming or going while open, appearing or
  // emptying) moves the groups below, even with the list's height unchanged (rows aging from one group
  // into another): they measure again before it's painted. A folded group's count changes nothing;
  // other height changes reach them through the list's resize, a frame later.
  const listed = searching ? items.length : pagedCount
  const drawnRows = open ? (useNeedsYouSection ? items.length : listed) : -1
  const present = items.length > 0
  const hasAllClear = allClear != null
  useLayoutEffect(() => viewport.flush(), [drawnRows, present, hasAllClear, searching, viewport])
  // Keep slice ready while closing so Collapse animates out the visible rows before unmounting.
  const shownItems = useMemo(
    () => (!useNeedsYouSection ? (listed === items.length ? items : items.slice(0, listed)) : []),
    [useNeedsYouSection, items, listed]
  )
  useLayoutEffect(() => {
    if (!useNeedsYouSection) {
      shownByGroup.current.set(id, open ? shownItems : [])
    } else if (!open) {
      shownByGroup.current.set(id, [])
    }
  }, [useNeedsYouSection, shownByGroup, id, open, shownItems])
  const section = useRef<HTMLElement | null>(null)
  useEmptySearchGroupFocus(section, listRef, searching, present)
  const unfold = useLatestHandler(() => setOpen(true))
  const { backItem, backFocused, backRowRef } = useBotItemGroupBack({
    items,
    rowKey,
    focusUid,
    focusIndex,
    shown: listed,
    open,
    unfold
  })
  const { confirming, request, dismiss } = useStaleCancellation(
    items,
    owner.botOf,
    searching,
    cancellationScope
  )
  // A group's Needs you also says what its bots need elsewhere, which its count leaves out.
  if (count === 0) {
    return null
  }
  const row = (item: BotItem, tabbable?: boolean): React.JSX.Element => {
    const key = rowKey(item)
    const bot = owner.botOf(item)
    return (
      <BotItemRow
        key={key}
        bot={bot}
        item={item}
        stale={id === 'stale'}
        snoozed={id === 'snoozed'}
        snoozing={snoozing}
        unseen={isBotItemUnseen(item, owner.seenOf(item))}
        selected={selected.has(key)}
        selecting={selected.size > 0}
        now={now}
        onSelect={onSelect}
        onAction={onAction}
        face={owner.faces ? bot : null}
        place={owner.placeOf(item)}
        person={owner.personOf(item)}
        // In a window, the window's slot is the list item and the Tab stop is chosen there.
        tabbable={tabbable}
        listItem={tabbable === undefined}
        searchMatch={searchMatches?.get(key)}
        enterTarget={enterTargetUid === key}
      />
    )
  }
  const fresh = closed ? items.filter((item) => isBotItemUnseen(item, owner.seenOf(item))) : []
  return (
    <section ref={section} className="flex flex-col">
      <BotPanelSectionHeader
        title={botItemGroupName(id, t)}
        fold={searching ? undefined : { open, onOpenChange: setOpen }}
        // Open, the rows count themselves; folded or searching, the count shows beside the title.
        summary={
          searching ? (
            count
          ) : open ? null : (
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
          onCancelAll && !searching && items.length > 0 ? (
            <Button variant="ghost" size="xs" className="h-6" onClick={request}>
              {t('bots.items.stale.cancelAll', 'Cancel all')}
            </Button>
          ) : null
        }
      />
      <Collapse open={Boolean(confirming && onCancelAll)}>
        {onCancelAll ? (
          <BotItemStaleCancelConfirm
            count={items.length}
            reason={staleReason}
            onKeep={dismiss}
            onConfirm={() => {
              dismiss()
              void onCancelAll()
            }}
          />
        ) : null}
      </Collapse>
      <Collapse open={open}>
        <div className="flex flex-col gap-0.5 pt-0.5">
          {useNeedsYouSection ? (
            <div className="flex flex-col gap-0.5">
              <BotNeedsYouSection
                backRow={backItem ? { uid: rowKey(backItem), ref: backRowRef } : null}
                rowKey={rowKey}
                bot={owner.needBot}
                asks={activeAsks}
                items={items}
                renderItem={row}
                revealUid={focusUid}
                offline={offline}
                expansion={{ open: expanded, onOpenChange: setExpanded }}
                focusFallback={focusFallback}
                onShownItems={(shown) => shownByGroup.current.set(id, open ? shown : [])}
              />
            </div>
          ) : (
            <>
              <BotItemRowsWindow
                items={shownItems}
                rowKey={groupRowKey}
                placed={owner.placed ?? null}
                viewport={viewport}
                label={botItemGroupName(id, t)}
                renderRow={row}
                backUid={backItem ? rowKey(backItem) : null}
                onBackFocused={backFocused}
                disabled={offline}
                recoverFocus={searching}
                searchArrows={searching}
              />
              {!searching ? (
                <BotItemGroupPaging
                  closed={closed}
                  more={total - listed}
                  moreReady={moreReady}
                  onMore={showMore}
                  onFewer={
                    listed > shownRowCount(total, BOT_ITEM_GROUP_ROWS)
                      ? () => setExpanded(false)
                      : null
                  }
                />
              ) : null}
            </>
          )}
        </div>
      </Collapse>
    </section>
  )
}
