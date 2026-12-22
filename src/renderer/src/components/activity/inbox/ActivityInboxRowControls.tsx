// Per-row read/unread, clear and pick, handed to every row through context so rows stay memoized: the handlers
// are stable and the pick state is read per row from the selection store.
import React, { createContext, useContext, useMemo, useRef, useState } from 'react'
import { Check, Clock, X } from 'lucide-react'
import { MarkUnreadIcon } from '@/components/icons/MarkUnreadIcon'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { BotItemSnoozeMenuItems, type BotItemSnoozing } from '@/components/bots/items/BotItemSnooze'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import type { ItemEntry } from './activity-inbox-bot-item-reads'
import type { ActivityInboxSnoozeTarget } from './ActivityInboxSnoozeHost'
import {
  isActivityInboxEntryClearable,
  isActivityInboxEntryNews,
  isActivityInboxEntryUnread
} from './activity-inbox-entry-state'
import { useActivityInboxPicked, type ActivityInboxSelection } from './activity-inbox-selection'
import type { ActivityInboxRowPick } from './ActivityInboxRow'

export type ActivityInboxRowHandlers = {
  selection: ActivityInboxSelection
  toggleRead: (entry: ActivityInboxEntry) => void
  clear: (entry: ActivityInboxEntry) => void
}

export type ActivityInboxRowContextValue = ActivityInboxRowHandlers & {
  snoozeItem?: (target: ActivityInboxSnoozeTarget, until: number | null) => void
  pickItemSnooze?: (target: ActivityInboxSnoozeTarget, onCancel?: () => void) => boolean
}

export const ActivityInboxRowHandlersContext = createContext<ActivityInboxRowContextValue | null>(
  null
)

const NO_PICK_KEY = ''

export function useActivityInboxRowControls(entry: ActivityInboxEntry): {
  readState?: 'unread' | 'read'
  /** The read state as assistive technology hears it; the row otherwise shows it by weight alone. */
  readLabel?: string
  pick?: ActivityInboxRowPick
  actions?: React.ReactNode
} {
  const t = useTranslate()
  const handlers = useContext(ActivityInboxRowHandlersContext)
  const news = handlers !== null && isActivityInboxEntryNews(entry)
  const picked = useActivityInboxPicked(
    handlers?.selection ?? NULL_SELECTION,
    news ? entry.key : NO_PICK_KEY
  )
  if (!handlers || !news) {
    return {}
  }
  const unread = isActivityInboxEntryUnread(entry)
  return {
    readState: unread ? 'unread' : 'read',
    readLabel: unread ? t('activityInbox.rowUnread', 'Unread') : t('activityInbox.rowRead', 'Read'),
    pick: {
      picked,
      label: t('activityInbox.select', 'Select'),
      onToggle: (range) => handlers.selection.toggle(entry.key, range)
    },
    actions: (
      <>
        <RowAction
          label={
            unread
              ? t('activityInbox.markRead', 'Mark as read')
              : t('activityInbox.markUnread', 'Mark as unread')
          }
          onClick={() => handlers.toggleRead(entry)}
        >
          {unread ? <Check className="size-3.5" /> : <MarkUnreadIcon className="size-3.5" />}
        </RowAction>
        {entry.kind === 'item' && handlers.snoozeItem && handlers.pickItemSnooze ? (
          <SnoozeRowAction
            entry={entry}
            snoozeItem={handlers.snoozeItem}
            pickItemSnooze={handlers.pickItemSnooze}
          />
        ) : null}
        {isActivityInboxEntryClearable(entry) ? (
          <RowAction
            label={t('activityInbox.clear', 'Clear')}
            onClick={() => handlers.clear(entry)}
          >
            <X className="size-3.5" />
          </RowAction>
        ) : null}
      </>
    )
  }
}

function focusSnoozeTrigger(trigger: HTMLButtonElement | null, fallbackRow?: Element | null): void {
  const row = trigger?.isConnected ? trigger.closest('[data-activity-inbox-key]') : fallbackRow
  if (!row?.isConnected) {
    return
  }
  // Reveal the hidden action pill via :focus-within on the row before focusing the trigger itself.
  row
    .querySelector<HTMLButtonElement>('[data-activity-inbox-row-button]')
    ?.focus({ preventScroll: true })
  if (trigger?.isConnected) {
    trigger.focus({ preventScroll: true })
  }
}

function SnoozeRowAction({
  entry,
  snoozeItem,
  pickItemSnooze
}: {
  entry: ItemEntry
  snoozeItem: (target: ActivityInboxSnoozeTarget, until: number | null) => void
  pickItemSnooze: (target: ActivityInboxSnoozeTarget, onCancel?: () => void) => boolean
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const handedOffToDialogRef = useRef(false)
  const dismissedByEscapeRef = useRef(false)
  const label = t('bots.items.snooze.menu', 'Snooze')
  const snoozing = useMemo<BotItemSnoozing>(
    () => ({
      snooze: (_items, until) => {
        snoozeItem({ bot: { hostId: entry.bot.hostId, id: entry.bot.id }, item: entry.item }, until)
      },
      pick: () => {
        const row = triggerRef.current?.closest('[data-activity-inbox-key]') ?? null
        const accepted = pickItemSnooze(
          { bot: { hostId: entry.bot.hostId, id: entry.bot.id }, item: entry.item },
          () => focusSnoozeTrigger(triggerRef.current, row)
        )
        if (accepted) {
          handedOffToDialogRef.current = true
        }
      },
      dialog: null
    }),
    [entry.bot.hostId, entry.bot.id, entry.item, snoozeItem, pickItemSnooze]
  )
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              ref={triggerRef}
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={label}
              className="size-5"
            >
              <Clock className="size-3.5" />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {label}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent
        align="end"
        data-activity-inbox-snooze-menu="true"
        onEscapeKeyDown={() => {
          dismissedByEscapeRef.current = true
        }}
        onCloseAutoFocus={(event) => {
          if (handedOffToDialogRef.current) {
            handedOffToDialogRef.current = false
            dismissedByEscapeRef.current = false
            event.preventDefault()
            return
          }
          if (dismissedByEscapeRef.current) {
            dismissedByEscapeRef.current = false
            event.preventDefault()
            focusSnoozeTrigger(triggerRef.current)
          }
        }}
      >
        <BotItemSnoozeMenuItems items={[entry.item]} snoozing={snoozing} inSubmenu={false} />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function RowAction({
  label,
  onClick,
  children
}: {
  label: string
  onClick: () => void
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={label}
          className="size-5"
          onClick={onClick}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

const NULL_SELECTION: ActivityInboxSelection = {
  subscribe: () => () => {},
  keys: () => new Set(),
  toggle: () => {},
  set: () => {},
  clear: () => {},
  setPickable: () => {}
}
