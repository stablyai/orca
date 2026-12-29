// What the inbox's rows, toolbar and keys do: open, read/unread, clear, pick and the bulk actions. Handlers are
// stable (they read current state through a ref) so 2,000 memoized rows don't re-render on every status ping.
import { useCallback, useEffect, useMemo, useRef } from 'react'
import type { AgentPaneThread } from '../threads/activity-thread-types'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import {
  isActivityInboxEntryClearable,
  isActivityInboxEntryNews,
  isActivityInboxEntryPickable,
  isActivityInboxEntryUnread,
  needsActivityInboxAttention
} from './activity-inbox-entry-state'
import { clearActivityInboxEntries } from './activity-inbox-clear'
import { isListedUnderUnreads } from './activity-inbox-filters'
import {
  markBotItemEntriesRead,
  markBotItemEntriesUnread,
  type BotItemsByBot,
  type ItemEntry
} from './activity-inbox-bot-item-reads'
import type { ActivityInboxSelection } from './activity-inbox-selection'
import type { ActivityInboxRowHandlers } from './ActivityInboxRowControls'
import type { ActivityInboxBulkAction } from './ActivityInboxBulkActions'
import type { ActivityInboxPickPreset } from './ActivityInboxPickControl'

type ThreadActions = {
  markThreadsRead: (threads: readonly AgentPaneThread[]) => void
  markThreadsUnread: (threads: readonly AgentPaneThread[]) => void
  markAllThreadsRead: () => void
}

type Inputs = {
  /** What the list shows now (Unreads applied); picks and keys act on these. */
  shownEntries: readonly ActivityInboxEntry[]
  itemsByBot: BotItemsByBot
  unreadItemRows: readonly ItemEntry[]
  threadActions: ThreadActions
  selection: ActivityInboxSelection
  unreadsOnly: boolean
  openedKey: string | null
  /** The opened item left Needs you: only its open reply keeps its row. */
  openedItemLeft: boolean
  setOpened: (entry: ActivityInboxEntry | null) => void
  setPopoverItem: (item: null) => void
}

const agentThreads = (entries: readonly ActivityInboxEntry[]): AgentPaneThread[] =>
  entries.flatMap((entry) => (entry.kind === 'agent' ? [entry.thread] : []))
const itemEntries = (entries: readonly ActivityInboxEntry[]): ItemEntry[] =>
  entries.filter((entry): entry is ItemEntry => entry.kind === 'item')

export function useActivityInboxActions(inputs: Inputs) {
  const ref = useRef(inputs)
  useEffect(() => {
    ref.current = inputs
  })

  const markRead = useCallback((entries: readonly ActivityInboxEntry[]) => {
    const { threadActions, itemsByBot } = ref.current
    const unread = entries.filter(
      (entry) => isActivityInboxEntryNews(entry) && isActivityInboxEntryUnread(entry)
    )
    if (unread.length === 0) {
      return
    }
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
    markBotItemEntriesUnread(itemEntries(read))
  }, [])

  const clear = useCallback((entries: readonly ActivityInboxEntry[]): boolean => {
    const { openedKey, setOpened, setPopoverItem, itemsByBot } = ref.current
    const cleared = entries.filter(isActivityInboxEntryClearable)
    if (clearActivityInboxEntries(cleared, itemsByBot) === 0) {
      return false
    }
    // The opened row would otherwise come back as a kept, gone row, and new activity would reopen its reply.
    if (cleared.some((entry) => entry.key === openedKey)) {
      setOpened(null)
      setPopoverItem(null)
    }
    return true
  }, [])

  const byKey = (key: string): ActivityInboxEntry | undefined =>
    ref.current.shownEntries.find((entry) => entry.key === key)

  // Opening a row marks only that row read: an agent through its acknowledgement, a bot item through its own mark.
  // Returns whether a row can leave the list with it.
  const openEntry = useCallback(
    (entry: ActivityInboxEntry) => {
      const { setOpened, setPopoverItem, threadActions, unreadsOnly, openedItemLeft } = ref.current
      setOpened(entry)
      if (entry.kind !== 'item') {
        setPopoverItem(null)
      }
      if (entry.kind === 'agent') {
        threadActions.markThreadsRead([entry.thread])
      } else if (entry.kind === 'item') {
        markRead([entry])
      }
      return unreadsOnly || openedItemLeft
    },
    [markRead]
  )

  const toggleRead = useCallback(
    (entry: ActivityInboxEntry) =>
      isActivityInboxEntryUnread(entry) ? markRead([entry]) : markUnread([entry]),
    [markRead, markUnread]
  )

  const markAllRead = useCallback(() => {
    const { threadActions, unreadItemRows, itemsByBot } = ref.current
    threadActions.markAllThreadsRead()
    markBotItemEntriesRead(unreadItemRows, itemsByBot)
  }, [])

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
    const pickable = shownEntries.filter(isActivityInboxEntryPickable)
    if (preset === 'none') {
      selection.clear()
      return
    }
    selection.set(
      pickable
        .filter(
          (entry) =>
            preset === 'all' || (preset === 'unread') === needsActivityInboxAttention(entry)
        )
        .map((entry) => entry.key)
    )
  }, [])

  const pickAll = useCallback(() => {
    const { selection, shownEntries } = ref.current
    const pickable = shownEntries.filter(isActivityInboxEntryPickable)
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
    /** Returns whether the row left the list, so keyboard focus moves on. */
    toggleReadByKey: useCallback(
      (key: string) => {
        const entry = byKey(key)
        if (!entry || !isActivityInboxEntryNews(entry)) {
          return false
        }
        const { unreadsOnly, openedKey } = ref.current
        const leaves =
          unreadsOnly &&
          entry.kind !== 'access' &&
          entry.kind !== 'message' &&
          !entry.read &&
          !isListedUnderUnreads({ ...entry, read: true }, openedKey)
        toggleRead(entry)
        return leaves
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
      if (entry && isActivityInboxEntryPickable(entry)) {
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
