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
import { suppressComposerFocusForItemOpen } from '@/lib/text-input/focus/native-chat-composer-focus-intent'
import { useAppStore } from '@/store'
import { structuredAgentSessionTabId } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import type { Bot } from '../../../../../shared/bot-types'
import { isBotGroupMemberSession } from '../../../../../shared/bots/bot-group'
import type { BotItem } from '../../../../../shared/bots/items/bot-items'
import { openBotChatTab } from '../bot-session-open'
import { readBotChats } from '../chat-tree/use-bot-chat-tree'
import { openBotFromSidebar, openBotHomePanelFromSidebar } from '../sidebar/rows/BotRow'
import { askItemChatOpenTarget } from './bot-item-chat-open'
import { openBotItem } from './bot-item-open'
import { botItemLastRead } from './use-bot-items'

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

function shownChat(home: string): string | null {
  const state = useAppStore.getState()
  return selectWorkspaceShown(state, home)
    ? (selectFocusedChatTab(state, home)?.entityId ?? null)
    : null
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
 *  only, never a newer one that replaced it. */
function openItemChat(bot: Bot, session: string, retry: () => Promise<unknown>): ItemChatOpen {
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
  const placed = openBotChatTab(bot, session, intent, undefined, { retry, onSuperseded })
    .catch(() => false)
    .then((opened): ItemChatPlacement => {
      if (opened) {
        return shownChat(home) === session ? 'shown' : 'superseded'
      }
      return superseded ? 'superseded' : 'unplaced'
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
  if (!session || !opensHere(bot, session)) {
    return 'unplaced'
  }
  if (shownChat(home) === session) {
    return 'shown'
  }
  const opening = openItemChat(bot, session, async () =>
    openBotItemInItsChat(bot, item, null, true)
  )
  itemChatOpen = opening
  const placed = await opening.placed
  if (itemChatOpen === opening) {
    itemChatOpen = null
  }
  return current() ? placed : 'superseded'
}

/** An older open still landing would pull its chat over the one this item needs. */
function stopOlderChatOpen(): void {
  cancelPendingBotThreadOpen()
  cancelPendingChatOpen()
}

/** Any other item open in a panel supersedes a Needs you open in flight. */
export function supersedeItemOpen(): void {
  beginItemOpen()
}

/** A Needs you row in the bot's panel: when another of the bot's chats is in front, the item shows
 *  once its own chat is, or at once when that chat can't open; a superseded open shows nothing. */
export function openNeedsYouItem(bot: Bot, item: BotItem, show: () => void): void {
  const open = beginItemOpen()
  const sessions = answeredChatSessions(bot, item)
  const front = shownChat(folderWorkspaceKey(bot.folderWorkspaceId))
  if (!sessions || !front || sessions.includes(front)) {
    if (open.restoring) {
      stopOlderChatOpen()
    }
    show()
    return
  }
  void placeItemChat(bot, item, sessions, open.current).then((placed) => {
    if (placed !== 'superseded') {
      show()
    }
  })
}

/** Activity's Open in bot: an item that still needs an answer opens beside the chat that asked it,
 *  once that chat is in front. Any other item, or one whose chat can't open here, opens on Home. */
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
