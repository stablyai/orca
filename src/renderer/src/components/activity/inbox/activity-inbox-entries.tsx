// One notification in the flat inbox, and how each kind draws: an agent (or a bot's own chat), a bot's item in
// Needs you, or an access request. Every row has one shape: avatar, who, when, what, and where.
import React, { useSyncExternalStore } from 'react'
import { CircleHelp, UserPlus } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { reviewAccessRequest, type HostAccessRequest } from '@/lib/bot-access-requests'
import { AgentStateDot } from '@/components/agent/status/AgentStateDot'
import { BotAvatar } from '@/components/bots/avatars/BotAvatar'
import { openBotFromSidebar } from '@/components/bots/sidebar/rows/BotRow'
import { beginItemChatFollow } from '@/components/bots/items/opening/bot-item-beside-chat-open'
import { openBotItem } from '@/components/bots/items/opening/bot-item-open'
import { routeBotOpen } from '@/lib/workspace/ownership/route-bot-open'
import { isWorkspaceOwnedByThisWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import {
  botItemLastRead,
  botItemsLastRead,
  isBotItemsReadLanded
} from '@/components/bots/items/list/use-bot-items'
import {
  botNeedsYouItemsLastRead,
  readBotChatItems,
  useBotNeedsYouItems
} from '@/components/bots/hosts/use-bot-needs-you-items'
import { botItemForChat, chatSessionIdOfTab } from './activity-inbox-chat-item'
import { isBotDroppedByLiveHost } from './activity-inbox'
import { botItemLeftNeedsYou } from './activity-inbox-bot-item-reads'
import { useNow } from '@/lib/window-activity/use-now'
import { readBotHostState, subscribeToBotChanges } from '@/lib/bot-catalog-snapshot'
import { findBotByWorkspace } from '@/lib/bots/workspaces/bot-workspace'
import type { OwnerMessage } from '#shared/owner-messages/owner-message'
import type { OwnerMessageHost } from './owner-message-hosts'
import type { Bot } from '../../../../../shared/bot-types'
import { markdownPlainText } from '../../../../../shared/markdown/markdown-plain-text'
import { formatBotItemNumber, type BotItem } from '../../../../../shared/bots/items/bot-items'
import {
  activityThreadRowCopy,
  activityThreadStatusId,
  threadAgentStateLabel
} from '../threads/activity-thread-presentation'
import type { AgentPaneThread } from '../threads/activity-thread-types'
import { ActivityInboxRow, RowTimeLeft } from './ActivityInboxRow'
import { ActivityInboxMessageRow } from './ActivityInboxMessageRow'
import { ActivityInboxBotItemPopover } from './ActivityInboxBotItemPopover'
import { ThreadAgentMark, ThreadProjectMark } from './ActivityInboxThreadMarks'
import { useActivityInboxRowControls } from './ActivityInboxRowControls'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { CONNECTOR_SOURCE_NAMES } from '#shared/connectors/external-conversation-link'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'

export type ActivityInboxEntry =
  | {
      kind: 'message'
      key: string
      at: number
      message: OwnerMessage
      /** The computer that holds it, where it is cleared and its agent opened. */
      host: OwnerMessageHost
      /** The agent's row, while its pane is open. */
      thread: AgentPaneThread | null
      /** Listed until the owner clears it, opened or not. */
      read: false
      todo: true
      gone?: true
      openedOnly?: true
    }
  | {
      kind: 'agent'
      key: string
      at: number
      thread: AgentPaneThread
      ask: boolean
      /** Read rows stay listed, drawn read, until cleared. */
      read: boolean
      /** Blocked on you: it stays until answered, opened or not. */
      todo?: true
      /** The agent waits on your answer or permission, live or gone quiet; not a restart. */
      waitsForYou?: true
      /** The bot whose workspace the agent runs in: its row is the bot's. */
      bot: Bot | null
      gone?: true
      /** Kept only because it was opened, even if its pane still exists. */
      openedOnly?: true
    }
  | {
      kind: 'item'
      key: string
      at: number
      bot: Bot
      item: BotItem
      read: boolean
      /** Its host is too old to say what is new to you: it stays until it is answered. */
      todo?: true
      gone?: true
      openedOnly?: true
    }
  | {
      kind: 'access'
      key: string
      at: number
      request: HostAccessRequest
      bot: Bot | null
      /** Kept only because you opened it: answered, or its pane closed. Opening it again does nothing. */
      gone?: true
      openedOnly?: true
    }

const botAvatar = (bot: Bot): React.JSX.Element => (
  <BotAvatar bot={bot} className="size-4 rounded-full" />
)

type RowProps<Kind extends ActivityInboxEntry['kind']> = {
  entry: Extract<ActivityInboxEntry, { kind: Kind }>
  isFirst?: boolean
  selected: boolean
  /** Records the row you opened, before it opens: it stays listed and highlighted. */
  onOpened: (entry: ActivityInboxEntry) => void
}

type EntryRowProps = {
  entry: ActivityInboxEntry
  isFirst?: boolean
  selected: boolean
  popoverOpen?: boolean
  /** Set for an item Unreads keeps past its reply, which reads nothing: whether it is known to have left Needs you. */
  keptLeft?: boolean
  onPopoverOpenChange?: (key: string, open: boolean, restoreFocus?: boolean) => void
  onClosePopover?: () => void
  onOpened: (entry: ActivityInboxEntry) => void
  onOpenThread: (thread: AgentPaneThread) => void
}

function sameEntry(a: ActivityInboxEntry, b: ActivityInboxEntry): boolean {
  if (a === b) {
    return true
  }
  if (a.kind !== b.kind || a.key !== b.key || a.at !== b.at || a.gone !== b.gone) {
    return false
  }
  if (a.kind !== 'access' && b.kind !== 'access' && a.read !== b.read) {
    return false
  }
  switch (a.kind) {
    case 'message':
      return (
        b.kind === 'message' &&
        a.message.id === b.message.id &&
        // /clear moves a chat's message to the session running it now.
        a.message.paneKey === b.message.paneKey &&
        a.host === b.host &&
        a.thread === b.thread
      )
    case 'agent':
      return (
        b.kind === 'agent' &&
        a.thread === b.thread &&
        a.ask === b.ask &&
        a.todo === b.todo &&
        a.waitsForYou === b.waitsForYou &&
        a.bot === b.bot
      )
    case 'item':
      return b.kind === 'item' && a.bot === b.bot && a.item === b.item && a.todo === b.todo
    case 'access':
      return b.kind === 'access' && a.request === b.request && a.bot === b.bot
  }
}

function sameEntryRowProps(prev: EntryRowProps, next: EntryRowProps): boolean {
  return (
    prev.isFirst === next.isFirst &&
    prev.selected === next.selected &&
    prev.popoverOpen === next.popoverOpen &&
    prev.keptLeft === next.keptLeft &&
    prev.onPopoverOpenChange === next.onPopoverOpenChange &&
    prev.onClosePopover === next.onClosePopover &&
    prev.onOpened === next.onOpened &&
    prev.onOpenThread === next.onOpenThread &&
    sameEntry(prev.entry, next.entry)
  )
}

export const ActivityInboxEntryRow = React.memo(function ActivityInboxEntryRow({
  entry,
  isFirst = false,
  selected,
  popoverOpen = false,
  keptLeft,
  onPopoverOpenChange,
  onClosePopover,
  onOpened,
  onOpenThread
}: EntryRowProps): React.JSX.Element {
  switch (entry.kind) {
    case 'message':
      return (
        <ActivityInboxMessageRow
          entry={entry}
          selected={selected}
          onOpened={onOpened}
          onOpenThread={onOpenThread}
        />
      )
    case 'agent':
      return (
        <AgentEntryRow
          entry={entry}
          isFirst={isFirst}
          selected={selected}
          onOpened={onOpened}
          onOpenThread={onOpenThread}
        />
      )
    case 'item':
      return (
        <ItemEntryRow
          entry={entry}
          isFirst={isFirst}
          selected={selected}
          popoverOpen={popoverOpen}
          keptLeft={keptLeft}
          onPopoverOpenChange={onPopoverOpenChange}
          onClosePopover={onClosePopover}
          onOpened={onOpened}
        />
      )
    case 'access':
      return (
        <AccessEntryRow entry={entry} isFirst={isFirst} selected={selected} onOpened={onOpened} />
      )
  }
}, sameEntryRowProps)

/** The bot's Home on the right, where its Needs you and items are; focus stays where the open put it. */
function showBotHomePanel(): void {
  const { setRightSidebarTab, setRightSidebarOpen } = useAppStore.getState()
  setRightSidebarTab('bot-activity')
  setRightSidebarOpen(true)
}

const ownsBotHome = (bot: Bot): boolean =>
  isWorkspaceOwnedByThisWindow(folderWorkspaceKey(bot.folderWorkspaceId), bot.hostId)

let pendingBotChatItemLookup: { token: number; controller: AbortController } | null = null
let nextBotChatItemLookupToken = 0

function cancelPendingBotChatItemLookup(): void {
  const previous = pendingBotChatItemLookup
  pendingBotChatItemLookup = null
  previous?.controller.abort()
}

/** Opens the item for a bot home chat from cache, or does one chat-scoped read on demand. */
function openBotChatItem(bot: Bot, thread: AgentPaneThread): void {
  cancelPendingBotChatItemLookup()
  const cached =
    botItemForChat(thread, botNeedsYouItemsLastRead(bot)) ??
    botItemForChat(thread, botItemsLastRead(bot))
  if (cached) {
    openBotItem(bot, cached.uid)
    return
  }
  const ownedHere = ownsBotHome(bot)
  if (ownedHere) {
    showBotHomePanel()
  }
  const chatId = chatSessionIdOfTab(thread.tab.id)
  if (!chatId) {
    return
  }
  const token = ++nextBotChatItemLookupToken
  const controller = new AbortController()
  pendingBotChatItemLookup = { token, controller }
  void readBotChatItems(bot, chatId)
    .catch(() => null)
    .then((read) => {
      if (pendingBotChatItemLookup?.token === token) {
        pendingBotChatItemLookup = null
      }
      if (controller.signal.aborted || token !== nextBotChatItemLookupToken || !read) {
        return
      }
      if (ownedHere && useAppStore.getState().activeWorktreeId !== thread.worktree.id) {
        return
      }
      const item = botItemForChat(thread, read.items)
      if (item) {
        openBotItem(bot, item.uid)
      }
    })
}

function AgentEntryRow({
  entry,
  isFirst,
  selected,
  onOpened,
  onOpenThread
}: RowProps<'agent'> & { onOpenThread: (thread: AgentPaneThread) => void }): React.JSX.Element {
  const { thread, bot } = entry
  const t = useTranslate()
  const { taskTitle, statusLine, statusKind, workspaceLabel } = activityThreadRowCopy(thread, t)
  const where = bot ? taskTitle : workspaceLabel
  const controls = useActivityInboxRowControls(entry)
  return (
    <ActivityInboxRow
      rowKey={entry.key}
      isFirst={isFirst}
      {...controls}
      avatar={bot ? botAvatar(bot) : <ThreadProjectMark thread={thread} />}
      title={bot ? bot.name : taskTitle}
      timestamp={thread.latestTimestamp}
      line={statusKind === 'message' ? markdownPlainText(statusLine) : statusLine}
      contextIcon={
        <AgentStateDot state={activityThreadStatusId(thread)} size="sm" unread={thread.unread} />
      }
      context={[threadAgentStateLabel(thread, t), where].filter(Boolean).join(' · ')}
      contextEnd={bot ? undefined : <ThreadAgentMark thread={thread} />}
      badge={entry.todo && !entry.gone ? t('activityInbox.toDo', 'To do') : undefined}
      selected={selected}
      onOpen={() => {
        onOpened(entry)
        // Its pane is closed: the row stays for you to see, but there is nothing to open.
        if (entry.gone) {
          return
        }
        cancelPendingBotChatItemLookup()
        onOpenThread(thread)
        // A chat in the bot's own home: the right side is that bot's page, so open the item this chat is
        // about, else its Home. A workspace nested under the home is no bot page, and an item request
        // nothing takes would fire later, when the bot next opens.
        if (bot && findBotByWorkspace([bot], thread.worktree.id) !== null) {
          openBotChatItem(bot, thread)
        }
      }}
    />
  )
}

function ItemEntryRow({
  entry,
  isFirst,
  selected,
  popoverOpen = false,
  keptLeft,
  onPopoverOpenChange,
  onClosePopover,
  onOpened
}: RowProps<'item'> & Omit<EntryRowProps, 'entry' | 'onOpenThread'>): React.JSX.Element {
  const { bot, item } = entry
  const gone = entry.gone === true
  const t = useTranslate()
  const ask = item.question?.gist ?? item.waitingAsk
  // Kept only because it was opened, it left Needs you (answered, snoozed or moved on): not proof of an answer.
  // Said only once a fresh read of the bot's Needs you items, from a host live now, shows it; until then (a host
  // reconnecting or offline) the row keeps its question. Only a kept row reads them, and none that Unreads keeps past its reply.
  const list = useBotNeedsYouItems(gone && keptLeft === undefined ? bot : null)
  const watch = gone ? subscribeToBotChanges : subscribeToNothing
  const live = useSyncExternalStore(watch, () => gone && readBotHostState(bot.hostId) === 'live')
  const botDropped = useSyncExternalStore(
    watch,
    () => gone && isBotDroppedByLiveHost(bot.hostId, bot.id, keptLeft !== undefined)
  )
  const now = useNow(60_000, gone && keptLeft === undefined)
  const status =
    gone && (keptLeft || botItemLeftNeedsYou(list, item.uid, now, live))
      ? t('activityInbox.itemNoLongerNeedsYou', 'No longer needs you')
      : ask || t('activityInbox.itemNeedsYou', 'Needs you')
  const canOpenInBot =
    !gone ||
    (!botDropped && (!isBotItemsReadLanded(bot) || Boolean(botItemLastRead(bot, item.uid))))
  const controls = useActivityInboxRowControls(entry)
  const openFullInBot = (): void => {
    onClosePopover?.()
    if (canOpenInBot) {
      cancelPendingBotChatItemLookup()
      if (ownsBotHome(bot)) {
        const follow = gone ? undefined : beginItemChatFollow(bot, item.uid, true)
        openBotFromSidebar(bot, () => openBotItem(bot, item.uid, undefined, follow))
      } else if (gone || !routeBotOpen(bot, { kind: 'item', uid: item.uid, followChat: true })) {
        openBotItem(bot, item.uid)
      }
    }
  }
  return (
    <ActivityInboxBotItemPopover
      bot={bot}
      item={item}
      open={popoverOpen}
      canOpenInBot={canOpenInBot}
      onOpenChange={(nextOpen, restoreFocus) =>
        onPopoverOpenChange?.(entry.key, nextOpen, restoreFocus)
      }
      onOpenInBot={openFullInBot}
      renderAnchor={(controlsId, anchorRef) => (
        <ActivityInboxRow
          ref={anchorRef}
          rowKey={entry.key}
          isFirst={isFirst}
          {...controls}
          avatar={botAvatar(bot)}
          title={bot.name}
          timestamp={item.lastActivityAt}
          line={item.title}
          contextIcon={<CircleHelp className="size-3" aria-hidden />}
          context={`${formatBotItemNumber(item.number)} · ${status}`}
          badge={entry.todo && !gone ? t('activityInbox.toDo', 'To do') : undefined}
          selected={selected}
          popupExpanded={popoverOpen}
          popupControlsId={controlsId}
          onOpen={(event) => {
            onOpened(entry)
            // Kept after leaving Needs you: open while the bot is live, unless a landed full Items list already dropped it.
            if (!canOpenInBot) {
              onClosePopover?.()
              return
            }
            const jumpToBot = getShortcutPlatform() === 'darwin' ? event.metaKey : event.ctrlKey
            if (jumpToBot) {
              openFullInBot()
              return
            }
            onPopoverOpenChange?.(entry.key, !popoverOpen, popoverOpen)
          }}
        />
      )}
    />
  )
}

function AccessEntryRow({
  entry,
  isFirst,
  selected,
  onOpened
}: RowProps<'access'>): React.JSX.Element {
  const { request, bot } = entry
  const t = useTranslate()
  // The name can be empty; the request toast falls back to the handle the same way.
  const requester = request.requester.name || request.requester.handle
  const source = CONNECTOR_SOURCE_NAMES[request.source]
  return (
    <ActivityInboxRow
      rowKey={entry.key}
      isFirst={isFirst}
      avatar={bot ? botAvatar(bot) : <UserPlus className="size-3.5 text-muted-foreground" />}
      title={bot?.name ?? requester}
      timestamp={request.createdAt}
      line={t('activityInbox.accessRequest', '{{name}} asked for access', { name: requester })}
      contextIcon={<UserPlus className="size-3" aria-hidden />}
      context={
        // Kept after it was decided or expired: no time left to count.
        entry.gone ? (
          t('activityInbox.accessContext', 'Access request · {{source}}', { source })
        ) : (
          <RowTimeLeft at={request.expiresAt}>
            {(left) =>
              t(
                'activityInbox.accessContextExpires',
                'Access request · {{source}} · Expires in {{left}}',
                { source, left }
              )
            }
          </RowTimeLeft>
        )
      }
      // A decision, not news: it stays until you decide it or it expires.
      badge={entry.gone ? undefined : t('activityInbox.toDo', 'To do')}
      selected={selected}
      onOpen={() => {
        onOpened(entry)
        // Answered since you opened it: reviewing it again would bring the closed request back.
        if (!entry.gone) {
          reviewAccessRequest(request)
        }
      }}
    />
  )
}
