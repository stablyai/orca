// What the inbox's rows, toolbar and keys do: open, read/unread, clear, pick and the bulk actions. Handlers are
// stable (they read current state through a ref) so 2,000 memoized rows don't re-render on every status ping.
import { useCallback, useEffect, useMemo, useRef } from 'react'
import type { AgentPaneThread } from '../threads/activity-thread-types'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import {
  isActivityInboxEntryClearable,
  isActivityInboxEntryNews,
  isActivityInboxEntryUnread,
  keptListedOnOpen
} from './activity-inbox-entry-state'
import { clearActivityInboxEntries } from './activity-inbox-clear'
import {
  buildBotItemEntries,
  markBotItemEntriesRead,
  markBotItemEntriesUnread,
  readAllBotItemEntries,
  type BotItemsByBot,
  type ItemEntry
} from './activity-inbox-bot-item-reads'
import { unreadBotItemEntriesNow } from './activity-inbox-bot-item-read-now'
import {
  noteBotItemsUnreadDuringReadAll,
  releaseBotItemReadAllHolds
} from '@/lib/bot-item-read-all-overlay'
import { botItemOthersLast } from './activity-inbox-bot-item-marks'
import { botRefKey } from '@/lib/bot-hosts'
import { useAppStore } from '@/store'
import type { Bot } from '../../../../../shared/bot-types'
import type { ActivityInboxSelection } from './activity-inbox-selection'
import type { ActivityInboxRowHandlers } from './ActivityInboxRowControls'
import type { ActivityInboxBulkAction, ActivityInboxPickPreset } from './ActivityInboxToolbar'

type ThreadActions = {
  markThreadsRead: (threads: readonly AgentPaneThread[]) => void
  markThreadsUnread: (threads: readonly AgentPaneThread[]) => void
  markAllThreadsRead: () => void
}

type Inputs = {
  entries: readonly ActivityInboxEntry[]
  /** What the list shows now (Unreads applied); picks and keys act on these. */
  shownEntries: readonly ActivityInboxEntry[]
  itemsByBot: BotItemsByBot
  threadActions: ThreadActions
  selection: ActivityInboxSelection
  /** Keeps rows listed under Unreads after they turn read. */
  keepListed: (keys: readonly string[]) => void
  openedKey: string | null
  setOpened: (entry: ActivityInboxEntry | null) => void
  setPopoverItem: (item: null) => void
}

const agentThreads = (entries: readonly ActivityInboxEntry[]): AgentPaneThread[] =>
  entries.flatMap((entry) => (entry.kind === 'agent' ? [entry.thread] : []))
const itemEntries = (entries: readonly ActivityInboxEntry[]): ItemEntry[] =>
  entries.filter((entry): entry is ItemEntry => entry.kind === 'item')

/** The open inbox's Mark all read. A failure toast outlives the inbox it came from, so its Try again runs the one
 *  open when it is clicked, over that inbox's rows, or nothing while none is. */
let openInboxMarkAllRead: (() => void) | null = null

function markAllReadAgain(): void {
  if (!openInboxMarkAllRead) {
    return
  }
  // Rows still held read past an unconfirmed call are unread to this click: let go first, so they go again.
  releaseBotItemReadAllHolds()
  openInboxMarkAllRead()
}

export function useActivityInboxActions(inputs: Inputs) {
  const ref = useRef(inputs)
  useEffect(() => {
    ref.current = inputs
  })

  const markRead = useCallback((entries: readonly ActivityInboxEntry[]) => {
    const { threadActions, itemsByBot, keepListed } = ref.current
    const unread = entries.filter(
      (entry) => isActivityInboxEntryNews(entry) && isActivityInboxEntryUnread(entry)
    )
    if (unread.length === 0) {
      return
    }
    keepListed(unread.map((entry) => entry.key))
    const threads = agentThreads(unread)
    if (threads.length > 0) {
      threadActions.markThreadsRead(threads)
    }
    markBotItemEntriesRead(itemEntries(unread), itemsByBot)
  }, [])

  const markUnread = useCallback((entries: readonly ActivityInboxEntry[]) => {
    const read = entries.filter(
      (entry) => isActivityInboxEntryNews(entry) && !isActivityInboxEntryUnread(entry)
    )
    const threads = agentThreads(read)
    if (threads.length > 0) {
      ref.current.threadActions.markThreadsUnread(threads)
    }
    const items = itemEntries(read)
    // Shown unread at once, though a Mark all read of the bot is on its way: the Unread goes after it.
    noteBotItemsUnreadDuringReadAll(
      items.map((entry) => ({ botKey: botRefKey(entry.bot), uid: entry.item.uid }))
    )
    markBotItemEntriesUnread(items)
  }, [])

  const clear = useCallback((entries: readonly ActivityInboxEntry[]): boolean => {
    const { openedKey, setOpened } = ref.current
    const cleared = entries.filter(isActivityInboxEntryClearable)
    if (clearActivityInboxEntries(cleared) === 0) {
      return false
    }
    // The opened row would otherwise come back as a kept, gone row.
    if (cleared.some((entry) => entry.key === openedKey)) {
      setOpened(null)
    }
    return true
  }, [])

  const byKey = (key: string): ActivityInboxEntry | undefined =>
    ref.current.shownEntries.find((entry) => entry.key === key)

  // Opening a row marks only that row read: an agent through its acknowledgement, a bot item through its own mark.
  const openEntry = useCallback(
    (entry: ActivityInboxEntry) => {
      const { setOpened, setPopoverItem, threadActions, keepListed } = ref.current
      setOpened(entry)
      if (entry.kind !== 'item') {
        setPopoverItem(null)
      }
      // Read or not: an item answered in its popover must not leave the list and take the popover with it.
      keepListed(keptListedOnOpen(entry))
      if (entry.kind === 'agent') {
        threadActions.markThreadsRead([entry.thread])
      } else if (entry.kind === 'item') {
        markRead([entry])
      }
    },
    [markRead]
  )

  const toggleRead = useCallback(
    (entry: ActivityInboxEntry) =>
      isActivityInboxEntryUnread(entry) ? markRead([entry]) : markUnread([entry]),
    [markRead, markUnread]
  )

  const markAllRead = useCallback((): void => {
    const { threadActions, itemsByBot, entries, keepListed } = ref.current
    // As things stand now, not as last drawn: a Try again's rows that were held read have just been let go.
    const unreadItemRows = unreadBotItemEntriesNow(
      entries,
      itemsByBot,
      useAppStore.getState().botItemActivityMarks
    )
    const itemRows = new Set<ActivityInboxEntry>(unreadItemRows)
    // Only rows this reads: a gone row or a to-do would come back under Unreads still unread.
    keepListed(
      entries
        .filter(
          (entry) =>
            itemRows.has(entry) ||
            (entry.kind !== 'item' &&
              isActivityInboxEntryNews(entry) &&
              isActivityInboxEntryUnread(entry))
        )
        .map((entry) => entry.key)
    )
    threadActions.markAllThreadsRead()
    // A retry after the host's items changed reads the bot's rows as they are now, not as clicked.
    const recompute = (bot: Bot): number | null => {
      const botKey = botRefKey(bot)
      const state = ref.current.itemsByBot.get(botKey)
      if (!state) {
        return null
      }
      const unread = buildBotItemEntries(
        new Map([[botKey, state]]),
        new Map([[botKey, bot]]),
        useAppStore.getState().botItemActivityMarks,
        null
      ).filter((entry) => !entry.read && !entry.todo)
      return unread.length > 0
        ? Math.max(...unread.map((entry) => botItemOthersLast(entry.item)))
        : null
    }
    // Try again re-reads the inbox as it is then: only what is still unread goes.
    readAllBotItemEntries(unreadItemRows, itemsByBot, recompute, markAllReadAgain)
  }, [])

  useEffect(() => {
    openInboxMarkAllRead = markAllRead
    return () => {
      if (openInboxMarkAllRead === markAllRead) {
        openInboxMarkAllRead = null
      }
    }
  }, [markAllRead])

  const pickedEntries = (): ActivityInboxEntry[] => {
    const picked = ref.current.selection.keys()
    return ref.current.shownEntries.filter((entry) => picked.has(entry.key))
  }

  const bulk = useCallback(
    (action: ActivityInboxBulkAction) => {
      const picked = pickedEntries()
      if (action === 'read') {
        markRead(picked)
      } else if (action === 'unread') {
        markUnread(picked)
      } else {
        clear(picked)
      }
      ref.current.selection.clear()
    },
    [markRead, markUnread, clear]
  )

  const pickPreset = useCallback((preset: ActivityInboxPickPreset) => {
    const { selection, shownEntries } = ref.current
    const pickable = shownEntries.filter(isActivityInboxEntryNews)
    if (preset === 'none') {
      selection.clear()
      return
    }
    selection.set(
      pickable
        .filter(
          (entry) => preset === 'all' || (preset === 'unread') === isActivityInboxEntryUnread(entry)
        )
        .map((entry) => entry.key)
    )
  }, [])

  const pickAll = useCallback(() => {
    const { selection, shownEntries } = ref.current
    const pickable = shownEntries.filter(isActivityInboxEntryNews)
    if (pickable.length > 0 && pickable.every((entry) => selection.keys().has(entry.key))) {
      selection.clear()
    } else {
      selection.set(pickable.map((entry) => entry.key))
    }
  }, [])

  const rowHandlers = useMemo<ActivityInboxRowHandlers>(
    () => ({
      selection: inputs.selection,
      toggleRead,
      clear: (entry) => {
        clear([entry])
      }
    }),
    [inputs.selection, toggleRead, clear]
  )

  return {
    rowHandlers,
    openEntry,
    markAllRead,
    bulk,
    pickPreset,
    pickAll,
    hasClearable: (entries: readonly ActivityInboxEntry[]) =>
      entries.some(isActivityInboxEntryClearable),
    toggleReadByKey: useCallback(
      (key: string) => {
        const entry = byKey(key)
        if (entry && isActivityInboxEntryNews(entry)) {
          toggleRead(entry)
        }
      },
      [toggleRead]
    ),
    clearByKey: useCallback(
      (key: string) => {
        const entry = byKey(key)
        return entry !== undefined && clear([entry])
      },
      [clear]
    ),
    pickByKey: useCallback((key: string, range: boolean) => {
      const entry = byKey(key)
      if (entry && isActivityInboxEntryNews(entry)) {
        ref.current.selection.toggle(key, range)
      }
    }, []),
    dropPicks: useCallback(() => {
      if (ref.current.selection.keys().size === 0) {
        return false
      }
      ref.current.selection.clear()
      return true
    }, [])
  }
}
