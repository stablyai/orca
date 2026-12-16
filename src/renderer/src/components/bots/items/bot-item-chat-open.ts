// A Needs you item opens beside the chat that asked it, once that chat is in front.
import { botTarget } from '@/lib/bot-hosts'
import { cancelPendingBotThreadOpen } from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import {
  cancelPendingChatOpen,
  historyChatOpenKey,
  watchChatOpenIntent
} from '@/lib/agent-session/open/chat-open-intent'
import { openingPairedHostId } from '@/lib/agent-session/open/structured-session-open-host'
import { selectFocusedChatTab } from '@/lib/focused-chat-workers'
import { isSharedBotPlaceholder } from '@/lib/shared-bot-placeholder'
import { selectWorkspaceShown } from '@/lib/workspace/creation/worktree-creation-surface'
import {
  isTabOwnedByThisWindow,
  isWorkspaceOwnedByThisWindow
} from '@/lib/workspace/ownership/window-ownership-client'
import { suppressComposerFocusForItemOpen } from '@/components/native-chat/composer/focus/native-chat-composer-focus-intent'
import { useAppStore } from '@/store'
import { structuredAgentSessionTabId } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import { openBotFromSidebar, openBotHomePanelFromSidebar } from '../BotRow'
import { openBotChatTab } from '../bot-session-open'
import { readBotChatLiveSession } from '../use-bot-chat-tree'
import { openBotItem } from './bot-item-open'
import { botItemLastRead } from './use-bot-items'

/** The chat session an item belongs beside, or null where the open stays as it was: another bot's
 *  item, a teammate's copy, an unlisted shared bot, or an automation run (which may have no chat). */
export function itemChatSession(bot: Bot, item: BotItem): string | null {
  if (item.owner.botId !== bot.id || bot.shareViewer || isSharedBotPlaceholder(bot)) {
    return null
  }
  const id =
    item.chat.kind === 'automation'
      ? null
      : item.chat.gone
        ? bot.chatSessionId
        : item.chat.kind === 'home'
          ? (bot.chatSessionId ?? item.chat.id)
          : item.chat.id
  return id ? (readBotChatLiveSession(bot, id) ?? id) : null
}

/** A /clear keeps the item's chat id at its root while a tab may be keyed by either session. */
function isItemChat(entityId: string, session: string, rootId: string): boolean {
  return entityId === session || entityId === rootId
}

function showsItemChat(home: string, session: string, rootId: string): boolean {
  const state = useAppStore.getState()
  const tab = selectWorkspaceShown(state, home) ? selectFocusedChatTab(state, home) : null
  return tab !== null && isItemChat(tab.entityId, session, rootId)
}

function opensHere(bot: Bot, session: string): boolean {
  const home = folderWorkspaceKey(bot.folderWorkspaceId)
  return (
    isWorkspaceOwnedByThisWindow(home, bot.hostId) &&
    isTabOwnedByThisWindow(home, structuredAgentSessionTabId(session), bot.hostId)
  )
}

type ItemChatOpen = { placed: Promise<boolean>; cancel: () => void }

/** Brings the item's chat to the front without its composer taking focus. `placed`: it opened and is
 *  the chat shown. `cancel` stops this open only, never a newer one that replaced it. */
function openItemChat(
  bot: Bot,
  session: string,
  rootId: string,
  retry: () => Promise<unknown>
): ItemChatOpen {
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
      (tab) => tab.id === tabId && isItemChat(tab.entityId, session, rootId)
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
  const placed = openBotChatTab(bot, session, intent, retry)
    .catch(() => false)
    .then((opened) => opened && showsItemChat(home, session, rootId))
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

// Every item open, from Activity or a panel: only the newest shows its item or brings its chat forward.
let itemOpen = 0
let itemChatOpen: ItemChatOpen | null = null

/** Supersedes any item open in flight. `restoring`: one was still bringing its chat forward. */
function beginItemOpen(): { current: () => boolean; restoring: boolean } {
  const restoring = itemChatOpen !== null
  itemChatOpen?.cancel()
  itemChatOpen = null
  const mine = ++itemOpen
  return { current: () => mine === itemOpen, restoring }
}

/** Brings the item's chat forward as the newest item open; true once it is the chat shown. */
async function placeItemChat(bot: Bot, session: string, item: BotItem): Promise<boolean> {
  const opening = openItemChat(bot, session, item.chat.id, async () =>
    openBotItemInItsChat(bot, item, null, true)
  )
  itemChatOpen = opening
  const placed = await opening.placed
  if (itemChatOpen === opening) {
    itemChatOpen = null
  }
  return placed
}

/** The chat in front already holds the item: an older open still landing would pull another over it. */
function stopOlderChatOpen(): void {
  cancelPendingBotThreadOpen()
  cancelPendingChatOpen()
}

/** Any other item open in a panel supersedes a Needs you open in flight. */
export function supersedeItemOpen(): void {
  beginItemOpen()
}

/** A Needs you row in the bot's panel: when another of the bot's chats is in front, the item shows
 *  once its own chat is; a superseded or failed open shows nothing. */
export function openNeedsYouItem(bot: Bot, item: BotItem, show: () => void): void {
  const open = beginItemOpen()
  const session = itemChatSession(bot, item)
  const home = folderWorkspaceKey(bot.folderWorkspaceId)
  const state = useAppStore.getState()
  const focused = selectWorkspaceShown(state, home) ? selectFocusedChatTab(state, home) : null
  if (
    !session ||
    !focused ||
    isItemChat(focused.entityId, session, item.chat.id) ||
    !opensHere(bot, session)
  ) {
    if (open.restoring) {
      stopOlderChatOpen()
    }
    show()
    return
  }
  void placeItemChat(bot, session, item).then((placed) => {
    if (placed && open.current()) {
      show()
    }
  })
}

/** Activity's Open in bot: an item that still needs an answer opens beside the chat that asked it,
 *  once that chat is in front. Any other item, or a chat another window shows, opens on Home. */
export function openBotItemInItsChat(
  bot: Bot,
  shown: BotItem,
  trigger: Element | null,
  needsAnswer: boolean
): void {
  const item = botItemLastRead(bot, shown.uid) ?? shown
  const session = needsAnswer ? itemChatSession(bot, item) : null
  const open = beginItemOpen()
  if (!session || !opensHere(bot, session)) {
    openBotHomePanelFromSidebar(bot, () => openBotItem(bot, item.uid))
    return
  }
  const home = folderWorkspaceKey(bot.folderWorkspaceId)
  openBotFromSidebar(
    bot,
    () => openBotItem(bot, item.uid, item.owner.botId, trigger),
    async (listed, current) => {
      const wanted = (): boolean => current() && open.current()
      if (!wanted()) {
        return false
      }
      if (!showsItemChat(home, session, item.chat.id)) {
        return (await placeItemChat(listed, session, item)) && wanted()
      }
      stopOlderChatOpen()
      return true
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
