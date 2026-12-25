// A Needs you item opens beside the chat that asked it, never waiting for that chat's host.
import { botTarget } from '@/lib/bot-hosts'
import { cancelPendingBotThreadOpen } from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import {
  cancelPendingChatOpen,
  historyChatOpenKey,
  watchChatOpenIntent
} from '@/lib/agent-session/open/chat-open-intent'
import { openingPairedHostId } from '@/lib/agent-session/open/structured-session-open-host'
import { findOpenSessionInTwinRow } from '@/lib/agent-session/open/twin-row-session-focus'
import { selectFocusedChatTab } from '@/lib/focused-chat-workers'
import { isSharedBotPlaceholder } from '@/lib/shared-bot-placeholder'
import { selectWorkspaceShown } from '@/lib/workspace/creation/worktree-creation-surface'
import {
  isTabOwnedByThisWindow,
  isWorkspaceOwnedByThisWindow
} from '@/lib/workspace/ownership/window-ownership-client'
import {
  markItemChatReveal,
  suppressComposerFocusForItemOpen
} from '@/lib/text-input/focus/native-chat-composer-focus-intent'
import { useAppStore } from '@/store'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { structuredAgentSessionTabId } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { Bot } from '../../../../../shared/bot-types'
import { isBotGroupMemberSession } from '../../../../../shared/bots/bot-group'
import type { BotItem } from '../../../../../shared/bots/items/bot-items'
import { openBotChatTab } from '../bot-session-open'
import { readBotChats } from '../chat-tree/use-bot-chat-tree'
import { openBotFromSidebar, openBotHomePanelFromSidebar } from '../sidebar/rows/BotRow'
import { askItemChatOpenTarget } from './bot-item-chat-open'
import { openBotItem } from './bot-item-open'
import { beginItemOpen, supersedeItemOpen, trackItemChatOpen } from './newest-item-open'
import { botItemLastRead } from './use-bot-items'
import { watchUserLeavingItem } from './user-leaving-item'

/** The sessions an open tab of the chat an item's answer goes to can be keyed by, or null where the
 *  open stays as it was: another bot's item, a teammate's copy, an unlisted shared bot, a group room's
 *  chat (it opens the room, not Home), or an automation run (which may have no chat). */
export function answeredChatSessions(bot: Bot, item: BotItem): string[] | null {
  if (item.owner.botId !== bot.id || bot.shareViewer || isSharedBotPlaceholder(bot)) {
    return null
  }
  const asker = item.question?.askedIn
  const { id, kind } = asker ?? item.chat
  if (kind === 'automation' || isBotGroupMemberSession(id)) {
    return null
  }
  const gone = !asker && item.chat.gone
  const roots = [gone ? null : id, gone || kind === 'home' ? bot.chatSessionId : null]
  const chats = readBotChats(bot)
  // A /clear keeps the chat's id at its root while its tab is keyed by the session running it now.
  return roots.flatMap((root) => {
    const live = root && chats.find((chat) => chat.chatId === root)?.liveSessionId
    return root ? (live ? [live, root] : [root]) : []
  })
}

function openTabSession(home: string, sessions: readonly string[]): string | undefined {
  const tabs = useAppStore.getState().unifiedTabsByWorktree[home] ?? []
  return sessions.find((session) =>
    tabs.some((tab) => tab.contentType === 'agent-session' && tab.entityId === session)
  )
}

function shownChatTab(home: string): Tab | null {
  const state = useAppStore.getState()
  return selectWorkspaceShown(state, home) ? selectFocusedChatTab(state, home) : null
}

function opensHere(bot: Bot, session: string): boolean {
  const home = folderWorkspaceKey(bot.folderWorkspaceId)
  return (
    isWorkspaceOwnedByThisWindow(home, bot.hostId) &&
    isTabOwnedByThisWindow(home, structuredAgentSessionTabId(session), bot.hostId)
  )
}

/** `shown`: the item's chat is in front. `unplaced`: it can't be, so the item opens without it.
 *  `superseded`: the user went elsewhere, so nothing more opens. */
type ItemChatPlacement = 'shown' | 'unplaced' | 'superseded'

type ItemChatOpen = { placed: Promise<ItemChatPlacement>; cancel: () => void }

/** Brings the item's chat to the front without its composer taking focus. `cancel` stops this open
 *  only, never a newer one that replaced it. Quiet: the item opens either way. */
function openItemChat(bot: Bot, session: string): ItemChatOpen {
  const home = folderWorkspaceKey(bot.folderWorkspaceId)
  cancelPendingBotThreadOpen()
  const source = {
    kind: 'history',
    structuredSession: { sessionId: session, workspaceId: home }
  } as const
  // The key activation watches under, so this open and its activation are one intent to cancel.
  const key = historyChatOpenKey(
    source,
    openingPairedHostId(source, botTarget(bot)) ?? LOCAL_EXECUTION_HOST_ID
  )
  const intent = watchChatOpenIntent(key)
  const ours = watchChatOpenIntent(key)
  // Once a newer navigation cancels this open, its focus requests are the user's own: they pass.
  const release = suppressComposerFocusForItemOpen((tabId) => {
    if (ours.moved()) {
      release()
      return false
    }
    return (useAppStore.getState().unifiedTabsByWorktree[home] ?? []).some(
      (tab) => tab.id === tabId && tab.entityId === session
    )
  })
  // Activation focuses A's split; focusing it here, as this open's own move, keeps the open from
  // reading it as the user leaving, while any other split change still cancels it.
  const state = useAppStore.getState()
  const tab = selectWorkspaceShown(state, home)
    ? state.unifiedTabsByWorktree[home]?.find(
        (each) => each.contentType === 'agent-session' && each.entityId === session
      )
    : undefined
  if (tab) {
    ours.navigate(() => state.focusGroup(home, tab.groupId))
  }
  let superseded = false
  const onSuperseded = (): void => {
    superseded = true
  }
  const placed = openBotChatTab(bot, session, intent, undefined, { onSuperseded, quiet: true })
    .catch(() => false)
    .then((opened): ItemChatPlacement => {
      if (!opened) {
        return superseded ? 'superseded' : 'unplaced'
      }
      const front = shownChatTab(home)
      if (front?.entityId !== session) {
        return 'superseded'
      }
      markRevealWhileShown(home, front.id)
      return 'shown'
    })
    .finally(() => {
      ours.stop()
      release()
    })
  return {
    placed,
    cancel: () => {
      if (!ours.moved()) {
        cancelPendingChatOpen()
      }
      ours.stop()
      release()
    }
  }
}

/** The chat's composer can mount after the open ends; leaving the chat before then ends its reveal. */
function markRevealWhileShown(home: string, tabId: string): void {
  const end = markItemChatReveal(tabId, () => unsubscribe())
  const unsubscribe = subscribeAppStoreKeys(
    [
      'activeView',
      'activeWorktreeId',
      'activePendingCreationId',
      'groupsByWorktree',
      'activeGroupIdByWorktree'
    ],
    () => {
      if (shownChatTab(home)?.id !== tabId) {
        end()
      }
    }
  )
}

/** Brings the chat the item's answer goes to forward, as the newest item open while `current`. Only an
 *  open tab is known to be live and not closed here; for any other chat its host says which it is. */
async function placeItemChat(
  bot: Bot,
  item: BotItem,
  sessions: readonly string[],
  current: () => boolean
): Promise<ItemChatPlacement> {
  stopOlderChatOpen()
  const home = folderWorkspaceKey(bot.folderWorkspaceId)
  let session = openTabSession(home, sessions)
  if (!session) {
    const target = await askItemChatOpenTarget(bot, item.uid)
    if (target === 'superseded' || !current()) {
      return 'superseded'
    }
    session = target?.answerSessionId
  }
  // A room, or a chat open only in a twin row, would take the window off the bot's own Home.
  if (
    !session ||
    isBotGroupMemberSession(session) ||
    !opensHere(bot, session) ||
    findOpenSessionInTwinRow(home, session)
  ) {
    return 'unplaced'
  }
  if (shownChatTab(home)?.entityId === session) {
    return 'shown'
  }
  const opening = openItemChat(bot, session)
  const settle = trackItemChatOpen(opening)
  const placed = await opening.placed
  settle()
  return current() ? placed : 'superseded'
}

/** Brings the chat of an item that already shows forward, unless the user goes back to work first. */
function followWithItemChat(
  bot: Bot,
  item: BotItem,
  sessions: readonly string[],
  current: () => boolean
): void {
  const stopWatching = watchUserLeavingItem(() => {
    if (current()) {
      supersedeItemOpen()
    }
  })
  void placeItemChat(bot, item, sessions, current).finally(stopWatching)
}

/** An older open still landing would pull its chat over the one this item needs. */
function stopOlderChatOpen(): void {
  cancelPendingBotThreadOpen()
  cancelPendingChatOpen()
}

/** A Needs you row in the bot's panel: the item shows at once and, when another of the bot's chats is
 *  in front, its own chat follows once it can open. */
export function openNeedsYouItem(bot: Bot, item: BotItem, show: () => void): void {
  const open = beginItemOpen()
  const sessions = answeredChatSessions(bot, item)
  const front = shownChatTab(folderWorkspaceKey(bot.folderWorkspaceId))?.entityId
  show()
  if (sessions && front && !sessions.includes(front)) {
    followWithItemChat(bot, item, sessions, open.current)
  } else if (open.restoring) {
    stopOlderChatOpen()
  }
}

/** Activity's Open in bot: an item that still needs an answer opens beside the chat that asked it:
 *  after the chat's open tab is in front, else on Home at once with the chat following. Any other
 *  item, or one whose chat can't open here, opens on Home. */
export function openBotItemInItsChat(
  bot: Bot,
  shown: BotItem,
  trigger: Element | null,
  needsAnswer: boolean
): void {
  const home = folderWorkspaceKey(bot.folderWorkspaceId)
  if (!isWorkspaceOwnedByThisWindow(home, bot.hostId)) {
    openBotItem(bot, shown.uid)
    return
  }
  // The Items list and Activity read on their own: the newer copy names the chat that asks now.
  const kept = botItemLastRead(bot, shown.uid)
  const item = kept && kept.version > shown.version ? kept : shown
  const sessions = needsAnswer ? answeredChatSessions(bot, item) : null
  const open = beginItemOpen()
  const openOnHome = (): void => openBotHomePanelFromSidebar(bot, () => openBotItem(bot, item.uid))
  if (!sessions) {
    openOnHome()
    return
  }
  if (!openTabSession(home, sessions)) {
    openBotHomePanelFromSidebar(bot, () => {
      if (open.current()) {
        openBotItem(bot, item.uid)
        // Only now: Home's own navigation would cancel a chat open already waiting on the host.
        followWithItemChat(bot, item, sessions, beginItemOpen().current)
      }
    })
    return
  }
  openBotFromSidebar(
    bot,
    () => openBotItem(bot, item.uid, item.owner.botId, trigger),
    async (listed, current) => {
      const wanted = (): boolean => current() && open.current()
      const placed = wanted() ? await placeItemChat(listed, item, sessions, wanted) : 'superseded'
      if (placed === 'unplaced') {
        openOnHome()
      }
      return placed === 'shown'
    }
  )
}

/** A pane kept open for the next item doesn't refocus on mount: it takes focus back from the chat the
 *  open brought forward or from where the open started, never from where the user went since. */
export function focusRetainedItemPane(trigger: Element | null): void {
  requestAnimationFrame(() => {
    const active = document.activeElement
    const pane = document.querySelector<HTMLElement>(
      '[data-right-sidebar-panel-column] [data-bot-item-pane]'
    )
    if (
      pane &&
      (active === null ||
        active === document.body ||
        active === trigger ||
        active.closest('[data-native-chat-root]'))
    ) {
      pane.focus({ preventScroll: true })
    }
  })
}
