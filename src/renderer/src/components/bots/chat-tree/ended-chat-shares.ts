// Chats shared with this account whose tab is open here: when one goes because it is shared no longer,
// its bot's Home Chat says so, and opens if that tab was in front.
import { botRefKey, callBotRpc, isSameBot, type BotRef } from '@/lib/bot-hosts'
import { openBotHomeTab } from '@/lib/bot-home-open'
import { readBots } from '@/lib/bot-catalog-snapshot'
import { useAppStore } from '@/store'
import { selectFrontTab } from '@/store/slices/tabs/active-tab-selection'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { createListenerSet } from '#shared/collections/listener-set'
import type { ChatTabOfSession } from './use-bot-chat-of-tab'

type OpenSharedChat = {
  tab: ChatTabOfSession
  bot: BotRef
  chatId: string
  title: string
  sharer: string
}
export type EndedChatShare = Omit<OpenSharedChat, 'tab'>

const open = new Map<string, OpenSharedChat>()
const listeners = createListenerSet()
let ended: readonly EndedChatShare[] = []
let front: string | null = null
let stopWatching: (() => void) | null = null

const tabKey = ({ workspaceId, sessionId }: ChatTabOfSession): string =>
  `${workspaceId}\0${sessionId}`

function readFront(): string | null {
  const tab = selectFrontTab(useAppStore.getState())
  return tab && tabKey({ workspaceId: tab.worktreeId, hostId: undefined, sessionId: tab.entityId })
}

const sameChat = (one: EndedChatShare, other: EndedChatShare): boolean =>
  one.chatId === other.chatId && isSameBot(one.bot, other.bot)

function setEnded(next: readonly EndedChatShare[]): void {
  if (next.length !== ended.length || next.some((share, index) => share !== ended[index])) {
    ended = next
    listeners.notify()
  }
}

/** Only the host knows whether the chat is still theirs: they may just have closed its tab. */
async function settleGoneTab({ tab: _tab, ...share }: OpenSharedChat, wasInFront: boolean) {
  const frontAfter = readFront()
  const { chats } = await callBotRpc(share.bot, 'bots.chatTree', {
    botId: share.bot.id,
    chatId: share.chatId
  })
  const bot = readBots().find((entry) => isSameBot(entry, share.bot))
  if (chats.length > 0 || !bot) {
    return
  }
  setEnded([...ended.filter((entry) => !sameChat(entry, share)), share])
  if (wasInFront && readFront() === frontAfter) {
    await openBotHomeTab(bot)
  }
}

function checkOpenChats(): void {
  const { unifiedTabsByWorktree } = useAppStore.getState()
  const frontBefore = front
  front = readFront()
  for (const [key, chat] of open) {
    const { workspaceId, sessionId } = chat.tab
    if (!unifiedTabsByWorktree[workspaceId]?.some((tab) => tab.entityId === sessionId)) {
      open.delete(key)
      settleGoneTab(chat, frontBefore === key).catch((error: unknown) =>
        console.warn('[bots] could not tell whether a shared chat ended:', error)
      )
    }
  }
  if (open.size === 0) {
    stopWatching?.()
    stopWatching = null
  }
}

/** Keeps a tab's shared chat as it was last seen; null once it is this account's to see anyway. */
export function noteSharedChatTab(tab: ChatTabOfSession, share: EndedChatShare | null): void {
  if (!share) {
    open.delete(tabKey(tab))
    return
  }
  open.set(tabKey(tab), { tab, ...share })
  setEnded(ended.filter((entry) => !sameChat(entry, share)))
  front = readFront()
  stopWatching ??= subscribeAppStoreKeys(
    [
      'unifiedTabsByWorktree',
      'groupsByWorktree',
      'activeGroupIdByWorktree',
      'activeWorktreeId',
      'activeWorkspaceKey',
      'activeView'
    ],
    checkOpenChats
  )
}

export const readEndedChatShares = (): readonly EndedChatShare[] => ended
export const subscribeToEndedChatShares = listeners.subscribe

export function dismissEndedChatShare(share: EndedChatShare): void {
  setEnded(ended.filter((entry) => entry !== share))
}

/** A message sent in the bot's Home Chat has moved on from them. */
export function clearEndedChatShares(homeSessionId: string): void {
  if (ended.length > 0) {
    const homes = new Set(
      readBots().flatMap((bot) => (bot.chatSessionId === homeSessionId ? [botRefKey(bot)] : []))
    )
    setEnded(ended.filter(({ bot }) => !homes.has(botRefKey(bot))))
  }
}
