// A bot's items in groups: Needs you (led by Orca's asks) and In progress open; Planned, Snoozed, Stale
// and Closed folded. Each shows five rows, then Show N more. Checked rows get the floating pill; Stale's header
// cancels them all. Asks have no checkbox, so selection and ranges never reach them.
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { useLatestHandler } from '@/lib/use-latest-handler'
import type { Bot } from '../../../../../shared/bot-types'
import {
  formatBotItemNumber,
  type BotItem,
  type BotItemStatus
} from '../../../../../shared/bots/bot-items'
import { BOT_ITEM_GROUP_IDS, type BotItemGroups } from '../../../../../shared/bots/bot-item-groups'
import { botErrorMessage } from '../bot-presentation'
import type { BotNeedsYouAsks } from '../BotNeedsYouSection'
import type { BotItemRowAction } from './BotItemRow'
import { useBotItemStatusNotes } from './BotItemStatusNoteDialog'
import { BotItemSelectionPill } from './BotItemSelectionPill'
import { botItemsByBot, setBotItemsStatus } from './use-bot-items'
import { useBotItemSnoozing } from './BotItemSnooze'
import { BOT_ITEMS_SCROLLER_ATTR, useBotItemsViewport } from './bot-items-viewport'
import { listOwner, type BotItemsListMembers } from './bot-items-list-owner'
import { BotItemGroup } from './BotItemGroup'

export type { BotItemsListMembers }

export type BotItemsListProps = {
  /** Status above the list, whose presence changes every windowed group’s offset. */
  allClear?: React.JSX.Element | null
  /** The bot whose items these are, or a group's members. */
  bot: Bot | BotItemsListMembers
  groups: BotItemGroups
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
}

export function BotItemsList(props: BotItemsListProps): React.JSX.Element {
  const { groups, onOpen, scroller: panelScroller } = props
  const owner = listOwner(props.bot, props.seenEventId, props.personMark)
  const { botOf } = owner
  const t = useTranslate()
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [anchor, setAnchor] = useState<string | null>(null)
  const ordered = useMemo(() => BOT_ITEM_GROUP_IDS.flatMap((id) => groups[id]), [groups])
  // Every row's number column fits the widest number, so titles start in one column at #100 too.
  const numberColumn = useMemo(
    (): React.CSSProperties & { '--bot-item-number-chars': number } => ({
      '--bot-item-number-chars': ordered.reduce(
        (widest, item) => Math.max(widest, formatBotItemNumber(item.number).length),
        0
      )
    }),
    [ordered]
  )
  const selectedItems = useMemo(
    () => ordered.filter((item) => selected.has(item.uid)),
    [ordered, selected]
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

  const select = useLatestHandler((item: BotItem, on: boolean, range: boolean): void => {
    setSelected((current) => {
      const next = new Set(current)
      const from = anchor ? ordered.findIndex((entry) => entry.uid === anchor) : -1
      const to = ordered.findIndex((entry) => entry.uid === item.uid)
      const uids =
        range && from >= 0
          ? ordered.slice(Math.min(from, to), Math.max(from, to) + 1).map((entry) => entry.uid)
          : [item.uid]
      uids.forEach((uid) => (on ? next.add(uid) : next.delete(uid)))
      return next
    })
    setAnchor(item.uid)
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
    } else if (action.kind === 'done') {
      void move([item], 'done')
    } else {
      void move([item], 'canceled')
    }
  })

  const staleReason =
    props.staleDays === null
      ? ''
      : t('bots.items.stale.reason', 'No activity for {{count}} days.', { count: props.staleDays })
  const list = (
    <div
      ref={listRef}
      className="flex flex-col gap-2"
      style={numberColumn}
      onKeyDown={(event) => event.key === 'Escape' && setSelected(new Set())}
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
