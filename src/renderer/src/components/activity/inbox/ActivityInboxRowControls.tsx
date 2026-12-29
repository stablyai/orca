// Per-row read/unread, clear and pick, handed to every row through context so rows stay memoized: the handlers
// are stable and the pick state is read per row from the selection store.
import React, { createContext, useContext } from 'react'
import { Check, X } from 'lucide-react'
import { MarkUnreadIcon } from '@/components/icons/MarkUnreadIcon'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import {
  isActivityInboxEntryClearable,
  isActivityInboxEntryNews,
  isActivityInboxEntryPickable,
  isActivityInboxEntryUnread
} from './activity-inbox-entry-state'
import { useActivityInboxPicked, type ActivityInboxSelection } from './activity-inbox-selection'
import type { ActivityInboxRowPick } from './ActivityInboxRow'

export type ActivityInboxRowHandlers = {
  selection: ActivityInboxSelection
  toggleRead: (entry: ActivityInboxEntry) => void
  clear: (entry: ActivityInboxEntry) => void
}

export const ActivityInboxRowHandlersContext = createContext<ActivityInboxRowHandlers | null>(null)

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
    handlers !== null && isActivityInboxEntryPickable(entry) ? entry.key : NO_PICK_KEY
  )
  if (entry.gone) {
    return { readState: 'read', readLabel: t('activityInbox.rowRead', 'Read') }
  }
  const clear = handlers ? (
    <RowAction label={t('activityInbox.clear', 'Clear')} onClick={() => handlers.clear(entry)}>
      <X className="size-3.5" />
    </RowAction>
  ) : null
  const pick = handlers
    ? {
        picked,
        label: t('activityInbox.select', 'Select'),
        onToggle: (range: boolean) => handlers.selection.toggle(entry.key, range)
      }
    : undefined
  if (handlers && entry.kind === 'message') {
    return {
      pick,
      actions: <OwnerMessageAction entry={entry} onDone={() => handlers.clear(entry)} />
    }
  }
  if (!handlers || !news) {
    return {}
  }
  const unread = isActivityInboxEntryUnread(entry)
  return {
    readState: unread ? 'unread' : 'read',
    readLabel: unread ? t('activityInbox.rowUnread', 'Unread') : t('activityInbox.rowRead', 'Read'),
    pick,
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
        {isActivityInboxEntryClearable(entry) ? clear : null}
      </>
    )
  }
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

/** A note is marked read; a question is set aside without an answer, which mails its agent nothing. */
function OwnerMessageAction({
  entry,
  onDone
}: {
  entry: Extract<ActivityInboxEntry, { kind: 'message' }>
  onDone: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return entry.message.kind === 'note' ? (
    <RowAction label={t('activityInbox.markRead', 'Mark as read')} onClick={onDone}>
      <Check className="size-3.5" />
    </RowAction>
  ) : (
    <RowAction
      label={t('activityInbox.clearUnanswered', 'Clear without answering')}
      onClick={onDone}
    >
      <X className="size-3.5" />
    </RowAction>
  )
}
