// Which chats somebody shared with this account were opened on this device; the others read "New".
import { useEffect, useSyncExternalStore } from 'react'
import { createListenerSet } from '#shared/collections/listener-set'
import type { Bot } from '#shared/bot-types'
import type { BotChatTreeChat } from '#shared/bots/chat-tree/bot-chat-tree'
import { isBotChatSharingReleased } from '#shared/bots/sharing/bot-chat-sharing-release'

const KEY = 'orca.openedSharedChats.v1'
/** The newest ones; one dropped after that many only reads "New" once more. */
const KEPT = 500
const changes = createListenerSet()
/** Null until read, so no chat reads "New" by mistake meanwhile. */
let opened: ReadonlySet<string> | null = null
let followsStorage = false

function readSaved(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]')
    return Array.isArray(saved) ? saved.filter((id) => typeof id === 'string') : []
  } catch {
    return []
  }
}

function load(): void {
  // What could not be saved stays for this window.
  opened = new Set([...(opened ?? []), ...readSaved()])
  changes.notify()
}

function subscribe(listener: () => void): () => void {
  const stop = changes.subscribe(listener)
  if (!followsStorage) {
    followsStorage = true
    // Other windows of the app open chats too.
    window.addEventListener('storage', ({ key }) => (key === null || key === KEY) && load())
    load()
  }
  return stop
}

const subscribeToNothing = (): (() => void) => () => {}

/** Null while not known, and while sharing isn't released. */
export function useOpenedSharedChats(): ReadonlySet<string> | null {
  return useSyncExternalStore(
    isBotChatSharingReleased() ? subscribe : subscribeToNothing,
    () => opened
  )
}

/** Whether somebody else's chat is in this bot's lists because it was shared with its viewer. */
export function isSharedWithViewer(
  { shareViewer: viewer }: Pick<Bot, 'shareViewer'>,
  { person, sharedWith }: Pick<BotChatTreeChat, 'person' | 'sharedWith'>
): boolean {
  return (
    viewer !== undefined &&
    sharedWith !== undefined &&
    viewer.accountId !== person?.accountId &&
    (sharedWith.everyone === true ||
      sharedWith.people.some((one) => one.accountId === viewer.accountId))
  )
}

/** For what is mounted while the chat has a tab, however it was opened. */
export function useSharedChatOpened(chatId: string | null): void {
  useEffect(() => {
    if (!chatId || opened?.has(chatId)) {
      return
    }
    const ids = [...new Set([...(opened ?? []), ...readSaved(), chatId])].slice(-KEPT)
    opened = new Set(ids)
    try {
      localStorage.setItem(KEY, JSON.stringify(ids))
    } catch {
      // Kept for this window only.
    }
    changes.notify()
  }, [chatId])
}
