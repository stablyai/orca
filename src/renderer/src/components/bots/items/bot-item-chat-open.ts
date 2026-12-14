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
  const id = item.chat.gone
    ? bot.chatSessionId
    : item.chat.kind === 'home'
      ? (bot.chatSessionId ?? item.chat.id)
      : item.chat.kind === 'automation'
        ? null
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
function openItemChat(bot: Bot, session: string, rootId: string): ItemChatOpen {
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
  const release = suppressComposerFocusForItemOpen((tabId) =>
    (useAppStore.getState().unifiedTabsByWorktree[home] ?? []).some(
      (tab) => tab.id === tabId && isItemChat(tab.entityId, session, rootId)
    )
  )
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
  const placed = openBotChatTab(bot, session, intent)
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

/** One panel's Needs you opens: when another of the bot's chats is in front, the item shows once its
 *  own chat is; only the latest open shows, and a failed one shows nothing. */
export function createItemChatSwitch(): {
  open: (bot: Bot, item: BotItem, show: () => void) => void
  cancel: () => void
} {
  let pending: ItemChatOpen | null = null
  const cancel = (): void => {
    pending?.cancel()
    pending = null
  }
  const open = (bot: Bot, item: BotItem, show: () => void): void => {
    cancel()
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
      show()
      return
    }
    const switching = openItemChat(bot, session, item.chat.id)
    pending = switching
    void switching.placed.then((placed) => {
      if (pending === switching) {
        pending = null
        if (placed) {
          show()
        }
      }
    })
  }
  return { open, cancel }
}

/** Activity's Open in bot: the item opens beside the chat that asked it, once that chat is in front.
 *  Any other item, or a chat another window shows, opens on the bot's Home as before. */
export function openBotItemInItsChat(bot: Bot, shown: BotItem, trigger: Element | null): void {
  const item = botItemLastRead(bot, shown.uid) ?? shown
  const session = itemChatSession(bot, item)
  if (!session || !opensHere(bot, session)) {
    openBotHomePanelFromSidebar(bot, () => openBotItem(bot, item.uid))
    return
  }
  const home = folderWorkspaceKey(bot.folderWorkspaceId)
  openBotFromSidebar(
    bot,
    () => openBotItem(bot, item.uid, item.owner.botId, trigger),
    async (listed, current) => {
      if (!showsItemChat(home, session, item.chat.id)) {
        return (await openItemChat(listed, session, item.chat.id).placed) && current()
      }
      // Already in front: an older open still landing would pull another chat over this item.
      cancelPendingBotThreadOpen()
      cancelPendingChatOpen()
      return current()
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
