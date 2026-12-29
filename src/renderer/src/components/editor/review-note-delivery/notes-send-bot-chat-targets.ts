import type { Bot } from '#shared/bot-types'
import type { BotChatTreeChat, BotChatTreeRead } from '#shared/bots/chat-tree/bot-chat-tree'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'

/** A bot chat this workspace's workers were dispatched from, as a place notes can go. */
export type NotesSendBotChatTarget = {
  key: string
  bot: Bot
  chat: BotChatTreeChat
  /** The session running the chat now: its `/clear` successor, when it has one. */
  sessionId: string
}

const LIVE_RANK: Record<BotChatTreeChat['live'], number> = { 'needs-you': 0, replying: 1, idle: 2 }

/** The key's host in the viewer's coordinates: a bot's runtime names its own host `local`. */
function viewerHost(host: string, botHostId: string): string {
  return host === LOCAL_EXECUTION_HOST_ID ? botHostId : host
}

/** The chats the bot placed this workspace's workers under; an older host only says so through the
 *  workers it shows. */
function dispatchedChatIds(
  read: BotChatTreeRead,
  botHostId: string,
  worktreeId: string,
  worktreeHostId: ExecutionHostId
): Set<string> {
  const chatIds = new Set<string>()
  if (read.workspaceChatsByHost) {
    for (const [key, chatId] of Object.entries(read.workspaceChatsByHost)) {
      const separator = key.indexOf('\0')
      if (
        separator > 0 &&
        key.slice(separator + 1) === worktreeId &&
        viewerHost(key.slice(0, separator), botHostId) === worktreeHostId
      ) {
        chatIds.add(chatId)
      }
    }
    return chatIds
  }
  for (const chat of read.chats) {
    for (const worker of [...chat.running, ...chat.finished]) {
      const placed = worker.worktreeId ?? worker.placedWorktreeId
      if (
        worker.dispatchId &&
        placed === worktreeId &&
        viewerHost(worker.hostId ?? LOCAL_EXECUTION_HOST_ID, botHostId) === worktreeHostId
      ) {
        chatIds.add(chat.chatId)
      }
    }
  }
  return chatIds
}

/** The open bot chats this workspace's workers were dispatched from, one row per chat, the ones
 *  waiting on the user first and the newest activity next. Chats listed among the workspace's own
 *  agents (`listedSessionIds`) are left out, so a bot's home never lists a chat twice. */
export function deriveNotesSendBotChatTargets(
  entries: readonly { bot: Bot; read: BotChatTreeRead | null }[],
  worktreeId: string,
  worktreeHostId: ExecutionHostId,
  listedSessionIds: ReadonlySet<string>
): NotesSendBotChatTarget[] {
  const targets = new Map<string, NotesSendBotChatTarget>()
  for (const { bot, read } of entries) {
    if (!read) {
      continue
    }
    const chatIds = dispatchedChatIds(read, bot.hostId, worktreeId, worktreeHostId)
    if (chatIds.size === 0) {
      continue
    }
    for (const chat of read.chats) {
      const sessionId = chat.liveSessionId ?? chat.chatId
      // A closed chat takes no message, and a run listed as a chat has no conversation to write in.
      if (
        !chatIds.has(chat.chatId) ||
        chat.closed ||
        chat.run ||
        listedSessionIds.has(chat.chatId) ||
        listedSessionIds.has(sessionId)
      ) {
        continue
      }
      const key = `${bot.hostId}\0${bot.id}\0${chat.chatId}`
      targets.set(key, { key, bot, chat, sessionId })
    }
  }
  return [...targets.values()].sort(
    (a, b) =>
      LIVE_RANK[a.chat.live] - LIVE_RANK[b.chat.live] ||
      b.chat.lastActiveAt - a.chat.lastActiveAt ||
      (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
  )
}
