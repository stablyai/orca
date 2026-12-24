import { chatPaneKey } from '../../../src/shared/agent-session/view/structured-agent-session-projection'
import type { WatchSnapshotChat } from './watch-snapshot'

export type WatchSessionKind = 'chat' | 'term' | 'item'
export type WatchBotChatAddress = { botId: string; chatId: string | null }

export function watchSessionKey(hostId: string, kind: WatchSessionKind, id: string): string {
  return `${hostId}|${kind}|${id}`
}

export function parseWatchSessionKey(
  key: string
): { hostId: string; kind: WatchSessionKind; id: string } | null {
  const first = key.indexOf('|')
  const second = key.indexOf('|', first + 1)
  if (first <= 0 || second <= first + 1 || second >= key.length - 1) {
    return null
  }
  const kind = key.slice(first + 1, second)
  if (kind !== 'chat' && kind !== 'term' && kind !== 'item') {
    return null
  }
  return { hostId: key.slice(0, first), kind, id: key.slice(second + 1) }
}

export function watchBotChatId(address: WatchBotChatAddress): string {
  return `bot:${JSON.stringify([address.botId, address.chatId])}`
}

export function watchBotChatAddress(id: string): WatchBotChatAddress | undefined {
  if (!id.startsWith('bot:')) {
    return undefined
  }
  try {
    const value: unknown = JSON.parse(id.slice(4))
    if (
      Array.isArray(value) &&
      value.length === 2 &&
      typeof value[0] === 'string' &&
      value[0] &&
      (typeof value[1] === 'string' || value[1] === null)
    ) {
      return { botId: value[0], chatId: value[1] }
    }
  } catch {
    return undefined
  }
}

export function watchChatKey(chat: WatchSnapshotChat): string {
  return watchSessionKey(
    chat.hostId,
    'chat',
    chat.botChat ? watchBotChatId(chat.botChat) : chat.sessionId
  )
}

export function watchChatAliases(chats: readonly WatchSnapshotChat[], includePrevious: boolean) {
  return new Map(
    chats.flatMap((chat) =>
      [chat.sessionId, ...(includePrevious ? (chat.previousSessionIds ?? []) : [])].flatMap(
        (id) => [
          [watchSessionKey(chat.hostId, 'chat', id), watchChatKey(chat)],
          [watchSessionKey(chat.hostId, 'term', chatPaneKey(id)), watchChatKey(chat)]
        ]
      )
    )
  )
}
