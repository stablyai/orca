// Activity with the app rail on: one flat list of notifications, newest first, like Slack's Activity. Never a
// monitor of what is running.
import { recomputeOn } from '@/lib/recompute-on'
import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'
import { createPortal } from 'react-dom'
import { useAppStore } from '@/store'
import { selectBotsEnabled } from '@/lib/bots-enabled'
import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { selectSidebarLineageParentIdentities } from '@/store/slices/worktrees/metadata/cross-store-lineage-parents'
import {
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { useTranslate } from '@/i18n/use-translate'
import { readBots, subscribeToBotChanges } from '@/lib/bot-catalog-snapshot'
import { botRefKey } from '@/lib/bot-hosts'
import { getFocusedAgentPaneKeyForWorktree } from '@/components/sidebar/workspace-card/activity/focused-agent-row-highlight'
import { useAllAgentPaneThreads } from '../threads/use-agent-pane-threads'
import { useActivityThreadActionBindings } from '../thread-list/use-activity-thread-action-bindings'
import type { ActivityThreadOpen } from '../thread-list/activity-thread-actions'
import type { AgentPaneThread } from '../threads/activity-thread-types'
import type { Bot } from '../../../../../shared/bot-types'
import {
  botItemEventId,
  parseBotItemEventId,
  type BotItem
} from '../../../../../shared/bots/bot-items'
import {
  markBotItemsSeen,
  noteBotItemSeen,
  noteBotItemsSeenMany,
  readBotItemsSeen,
  readBotItemsSeenVersion,
  subscribeBotItemsSeen
} from '@/lib/bot-items-seen'
import { activityInboxKind, isActivityInboxToDo } from './activity-inbox'
import { botOfWorkspace, isBotWorkspaceId } from './activity-inbox-bot-workspace'
import { activityThreadStatusId } from '../threads/activity-thread-presentation'
import { withOpenedEntry } from './activity-inbox-opened'
import { runActivityInboxOpen } from './activity-inbox-outside-input'
import {
  ActivityInboxBotItemsReader,
  isNewToYou,
  useActivityInboxBotSources,
  type BotItemsNeedingYou
} from './ActivityInboxBotRows'
import { ActivityInboxEntryRow, type ActivityInboxEntry } from './activity-inbox-entries'
import { ActivityInboxEmpty } from './ActivityInboxEmpty'
import { ActivityInboxMarkAllRead } from './ActivityInboxMarkAllRead'

type AgentEntry = Extract<ActivityInboxEntry, { kind: 'agent' }>
type ItemEntry = Extract<ActivityInboxEntry, { kind: 'item' }>
const NO_BOTS: readonly Bot[] = []

const itemEntryKey = (bot: Bot, item: BotItem): string => `item:${botRefKey(bot)}:${item.uid}`

const othersLastOf = (item: BotItem): number => parseBotItemEventId(item.othersLastEventId) ?? 0

function agentEntriesOf(
  threads: readonly AgentPaneThread[],
  bots: readonly Bot[]
): { entries: AgentEntry[]; hiddenUnread: AgentPaneThread[] } {
  const state = useAppStore.getState()
  const entries: AgentEntry[] = []
  // A bot's unread finished turns: not listed, but Mark all read still clears them, as it did when they were.
  const hiddenUnread: AgentPaneThread[] = []
  for (const thread of threads) {
    const kind = activityInboxKind(thread)
    // Read rows leave; an agent blocked on you is a to-do and stays until it is answered.
    const todo = kind !== null && isActivityInboxToDo(thread)
    if (kind === null || (!thread.unread && !todo)) {
      continue
    }
    // A bot's finished turns are its own work, not news to you; what it needs from you, and a failure only you
    // can fix, are. The same id-based check as the rail dot's, so the two never disagree.
    const hidden =
      kind === 'outcome' &&
      activityThreadStatusId(thread) !== 'failed' &&
      isBotWorkspaceId(state, bots, thread.worktree.id)
    if (hidden) {
      hiddenUnread.push(thread)
      continue
    }
    entries.push({
      kind: 'agent',
      key: `agent:${thread.paneKey}`,
      at: thread.latestTimestamp,
      thread,
      ask: kind === 'ask',
      ...(todo ? { todo: true as const } : {}),
      bot: botOfWorkspace(state, bots, thread.worktree)
    })
  }
  return { entries, hiddenUnread }
}

/** Highest event id among `items` (0 if none), to advance the bot's host cursor without covering unseen later events. */
function maxOthersLastOf(items: readonly BotItem[]): number {
  let max = 0
  for (const item of items) {
    max = Math.max(max, othersLastOf(item))
  }
  return max
}

/**
 * Agents waiting on you, bots' items in Needs you, access requests, and finished turns you haven't read, in one
 * list, newest first. A bot's own chats and workspaces show as that bot; dispatched child workers never show.
 */
export default function ActivityInbox({
  actionsTarget
}: {
  actionsTarget?: HTMLElement | null
}): React.JSX.Element {
  const t = useTranslate()
  const { storeData, allThreads } = useAllAgentPaneThreads()
  const allBots = useSyncExternalStore(subscribeToBotChanges, readBots)
  const botsEnabled = useAppStore(selectBotsEnabled)
  const bots = botsEnabled ? allBots : NO_BOTS
  const sources = useActivityInboxBotSources()
  const seenVersion = useSyncExternalStore(subscribeBotItemsSeen, readBotItemsSeenVersion)
  const [popoverItem, setPopoverItem] = useState<{
    key: string
    worktreeId: string | null
  } | null>(null)
  const activeWorktreeId = useAppStore((s) => s.activeWorktreeId)
  // Clear popover state when navigating to a different workspace so switching back never reopens a stale popover.
  if (popoverItem && popoverItem.worktreeId !== activeWorktreeId) {
    setPopoverItem(null)
  }
  const popoverItemKey =
    popoverItem && popoverItem.worktreeId === activeWorktreeId ? popoverItem.key : null
  const focusedPaneKey = useAppStore((s) =>
    s.activeView === 'terminal' && s.activeWorktreeId
      ? getFocusedAgentPaneKeyForWorktree(s, s.activeWorktreeId)
      : null
  )
  const rootRef = useRef<HTMLDivElement>(null)
  const attemptRef = useRef<AbortController | null>(null)
  const [opened, setOpened] = useState<ActivityInboxEntry | null>(null)
  const openedKey = opened?.key ?? null
  useLayoutEffect(
    () => () => {
      const attempt = attemptRef.current
      attemptRef.current = null
      attempt?.abort()
    },
    []
  )
  const [itemsByBot, setItemsByBot] = useState<ReadonlyMap<string, BotItemsNeedingYou>>(
    () => new Map()
  )
  const onItems = useCallback((key: string, value: BotItemsNeedingYou | undefined) => {
    setItemsByBot((previous) => {
      const current = previous.get(key)
      if (
        current === value ||
        (current !== undefined &&
          value !== undefined &&
          current.items === value.items &&
          current.seen === value.seen)
      ) {
        return previous
      }
      const next = new Map(previous)
      if (value) {
        next.set(key, value)
      } else {
        next.delete(key)
      }
      return next
    })
  }, [])

  // Which bot a workspace belongs to reads its nesting and its host's status: recompute when either changes.
  const lineage = useAppStoreWithHostStatuses((s, statuses) =>
    selectSidebarLineageParentIdentities(s, statuses)
  )
  const folders = useAppStore(selectFolderWorkspaces)
  const worktreeRows = useAppStore(selectWorktreesByRepo)
  const detectedRows = useAppStore(selectDetectedWorktreesByRepo)
  const { entries: agentEntries, hiddenUnread } = useMemo(
    () =>
      recomputeOn([lineage, folders, worktreeRows, detectedRows], () =>
        agentEntriesOf(allThreads, bots)
      ),
    [allThreads, bots, lineage, folders, worktreeRows, detectedRows]
  )
  // Item rows only for bots the dot counts (live, unpaused, with items needing you).
  const countedBotsByKey = useMemo(
    () => new Map(sources.bots.map(({ bot }) => [botRefKey(bot), bot])),
    [sources.bots]
  )
  const entries = useMemo(
    () =>
      recomputeOn([seenVersion], () => {
        const all: ActivityInboxEntry[] = [...agentEntries]
        for (const [botKey, botState] of itemsByBot) {
          const { items, seen } = botState
          const bot = countedBotsByKey.get(botKey)
          if (!bot) {
            continue
          }
          // An older host keeps no mark the inbox can read: its items are to-dos, listed until answered.
          const todo = seen === null
          for (const item of items ?? []) {
            const key = itemEntryKey(bot, item)
            // Keep the anchor mounted while its item popover is open.
            if (openedKey !== key && popoverItemKey !== key && !isNewToYou(bot, item, seen)) {
              continue
            }
            all.push({
              kind: 'item',
              key,
              at: item.lastActivityAt,
              bot,
              item,
              ...(todo ? { todo: true as const } : {})
            })
          }
        }
        // A request is a to-do: listed until it is decided or expires, opened or not.
        for (const request of sources.requests) {
          all.push({
            kind: 'access',
            key: `access:${request.hostId}:${request.requestId}`,
            at: request.createdAt,
            request,
            bot:
              bots.find((bot) => bot.id === request.botId && bot.hostId === request.hostId) ?? null
          })
        }
        const botOfThread = (thread: AgentPaneThread): Bot | null =>
          botOfWorkspace(useAppStore.getState(), bots, thread.worktree)
        return withOpenedEntry(all, opened, allThreads, botOfThread).sort((a, b) => b.at - a.at)
      }),
    [
      agentEntries,
      itemsByBot,
      countedBotsByKey,
      seenVersion,
      sources.requests,
      bots,
      opened,
      openedKey,
      popoverItemKey,
      allThreads
    ]
  )

  const agentThreads = useMemo(() => agentEntries.map((entry) => entry.thread), [agentEntries])
  // To-dos are left alone: an agent blocked on you stays unread until you open it or answer it.
  const markAllReadThreads = useMemo(
    () => [
      ...agentEntries.filter((entry) => !entry.todo).map((entry) => entry.thread),
      ...hiddenUnread
    ],
    [agentEntries, hiddenUnread]
  )
  const { selectThread, markThreadRead, markAllThreadsRead, hasUnreadThreads } =
    useActivityThreadActionBindings({
      visibleThreads: agentThreads,
      markAllReadThreads,
      acknowledgeAgents: storeData.acknowledgeAgents,
      unacknowledgeAgents: storeData.unacknowledgeAgents
    })

  // Opening a row marks only that row read: an agent through its acknowledgement, and a bot item through its
  // own per-item seen mark so the bot's other unread items stay listed and keep lighting the dot. Once every
  // listed Needs you item of that bot is seen, advance the host's mark up to the newest shown event.
  const openEntry = useCallback(
    (entry: ActivityInboxEntry, activate: (open: ActivityThreadOpen) => void) => {
      const previous = attemptRef.current
      const attempt = new AbortController()
      const { signal } = attempt
      attemptRef.current = attempt
      previous?.abort()
      if (signal.aborted) {
        return
      }
      const release = (): void => {
        if (attemptRef.current === attempt) {
          attemptRef.current = null
          setOpened(null)
          attempt.abort()
        }
      }
      const composer = entry.kind === 'agent' ? new AbortController() : undefined
      setOpened(entry)
      if (entry.kind !== 'item') {
        setPopoverItem(null)
      }
      runActivityInboxOpen(
        entry.kind === 'agent' ? rootRef.current : null,
        actionsTarget,
        signal,
        release,
        () => composer?.abort(),
        () => {
          if (entry.kind === 'agent') {
            markThreadRead(entry.thread)
          } else if (entry.kind === 'item' && !entry.gone && !entry.todo) {
            noteBotItemSeen(entry.bot, entry.item.uid, othersLastOf(entry.item))
            const botState = itemsByBot.get(botRefKey(entry.bot))
            if (
              !signal.aborted &&
              botState?.items &&
              botState.seen !== null &&
              botState.items.every((item) => !isNewToYou(entry.bot, item, botState.seen))
            ) {
              const upTo = maxOthersLastOf(botState.items)
              if (upTo > readBotItemsSeen(entry.bot)) {
                void markBotItemsSeen(entry.bot, botItemEventId(upTo))
              }
            }
          }
          if (!signal.aborted) {
            const composerSignal = composer ? AbortSignal.any([signal, composer.signal]) : signal
            activate({ signal, composerSignal, release })
          }
        }
      )
    },
    [actionsTarget, itemsByBot, markThreadRead]
  )
  useEffect(() => {
    recomputeOn([seenVersion], () => {
      for (const [key, botState] of itemsByBot) {
        const { items, seen } = botState
        const bot = countedBotsByKey.get(key)
        if (!bot || !items?.length || seen === null) {
          continue
        }
        if (items.some((item) => isNewToYou(bot, item, seen))) {
          continue
        }
        const upTo = maxOthersLastOf(items)
        if (upTo > readBotItemsSeen(bot)) {
          void markBotItemsSeen(bot, botItemEventId(upTo))
        }
      }
    })
  }, [itemsByBot, countedBotsByKey, seenVersion])

  // An opened item can receive another event while it stays selected.
  const unreadItemRows = useMemo(
    () =>
      recomputeOn([seenVersion], () =>
        entries.filter(
          (entry): entry is ItemEntry =>
            entry.kind === 'item' &&
            !entry.gone &&
            !entry.todo &&
            isNewToYou(entry.bot, entry.item, itemsByBot.get(botRefKey(entry.bot))?.seen ?? null)
        )
      ),
    [entries, itemsByBot, seenVersion]
  )
  const markAllRead = useCallback(() => {
    markAllThreadsRead()
    if (unreadItemRows.length === 0) {
      return
    }
    noteBotItemsSeenMany(
      unreadItemRows.map((entry) => ({
        bot: entry.bot,
        uid: entry.item.uid,
        eventId: othersLastOf(entry.item)
      }))
    )
    const botsToMark = new Map<string, { bot: Bot; upTo: number }>()
    for (const entry of unreadItemRows) {
      const key = botRefKey(entry.bot)
      if (botsToMark.has(key)) {
        continue
      }
      const listed = itemsByBot.get(key)?.items
      const upTo = listed ? maxOthersLastOf(listed) : othersLastOf(entry.item)
      botsToMark.set(key, { bot: entry.bot, upTo })
    }
    for (const { bot, upTo } of botsToMark.values()) {
      if (upTo > readBotItemsSeen(bot)) {
        void markBotItemsSeen(bot, botItemEventId(upTo))
      }
    }
  }, [itemsByBot, markAllThreadsRead, unreadItemRows])
  // To-dos (access requests, an older host's items) are left alone by Mark all read, so they never keep it enabled.
  const hasUnread = hasUnreadThreads || unreadItemRows.length > 0

  const focusedKey = focusedPaneKey === null ? null : `agent:${focusedPaneKey}`
  const selectedKey = openedKey ?? focusedKey

  // A bot whose items are still being read may hold the only rows: say nothing rather than "all caught up".
  const itemsPending = sources.bots.some(({ bot }) => !itemsByBot.get(botRefKey(bot))?.items)
  const actions = actionsTarget
    ? createPortal(
        <ActivityInboxMarkAllRead disabled={!hasUnread} onMarkAllRead={markAllRead} />,
        actionsTarget
      )
    : null

  const handlePopoverOpenChange = useCallback((key: string, open: boolean) => {
    setPopoverItem((current) =>
      open
        ? { key, worktreeId: useAppStore.getState().activeWorktreeId }
        : current?.key === key
          ? null
          : current
    )
  }, [])
  const closePopover = useCallback(() => {
    setPopoverItem(null)
  }, [])

  return (
    <div
      ref={rootRef}
      className="flex min-h-0 flex-1 flex-col overflow-y-auto px-1.5 pb-2 scrollbar-sleek"
    >
      {actions}
      {sources.bots.map(({ bot }) => (
        <ActivityInboxBotItemsReader key={botRefKey(bot)} bot={bot} onItems={onItems} />
      ))}
      {entries.length > 0 ? (
        <ul aria-label={t('appRail.activity', 'Activity')}>
          {entries.map((entry) => (
            <ActivityInboxEntryRow
              key={entry.key}
              entry={entry}
              selected={entry.key === selectedKey}
              popoverOpen={entry.key === popoverItemKey}
              onPopoverOpenChange={handlePopoverOpenChange}
              onClosePopover={closePopover}
              onOpened={openEntry}
              onOpenThread={selectThread}
            />
          ))}
        </ul>
      ) : itemsPending ? null : (
        <ActivityInboxEmpty />
      )}
    </div>
  )
}
