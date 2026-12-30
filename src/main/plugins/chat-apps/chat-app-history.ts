import type { ChatIncoming } from '#shared/plugins/workers/plugin-chat-protocol'
import { overheardText } from './chat-app-forwards'
import type { PluginChatConnection } from '../workers/parent-process/plugin-worker-chat-connections'

/** As for Lark: an answer never waits longer for what was said before. */
const HISTORY_MS = 2_000
const MOST_MESSAGES = 20

/** What was said right before a message, oldest first; undefined if the app cannot tell, null if it
 *  did not in time. `heard`: what Orca has of it itself, all of it new to the assistant. `since`: of
 *  the rest, only what came after the last post of this account there. */
export async function readChatAppHistory<Heard extends Pick<ChatIncoming, 'id' | 'sentAt'>>(
  live: Pick<PluginChatConnection, 'can' | 'history'> | undefined,
  { id: before, chat, thread, sentAt = Infinity }: ChatIncoming,
  me: string,
  { since, heard }: { since: boolean; heard: readonly Heard[] }
): Promise<(ChatIncoming | Heard)[] | null | undefined> {
  if (!live?.can.includes('history')) {
    return undefined
  }
  const from = { chat: chat.id, ...(thread ? { thread } : {}), before }
  const result = await live.history(
    { ...from, limit: MOST_MESSAGES },
    AbortSignal.timeout(HISTORY_MS)
  )
  if (result.kind !== 'done' || !result.messages) {
    return null
  }
  const end = result.messages.findIndex(({ id }) => id === before)
  // Never left to the plugin: words of another place would count as said here.
  const told = result.messages
    .slice(0, end === -1 ? undefined : end)
    .filter((said) => said.chat.id === chat.id && said.thread === thread)
    .filter((said) => (said.sentAt ?? 0) <= sentAt)
  // The last post may be a file without words.
  const unknown = told
    .slice(since ? told.findLastIndex(({ sender }) => sender.id === me) + 1 : 0)
    .filter(overheardText)
  const all = [...new Map([...unknown, ...heard].map((said) => [said.id, said])).values()]
  const inOrder = all.every((said) => said.sentAt !== undefined)
    ? all.toSorted((a, b) => a.sentAt! - b.sentAt!)
    : all
  return inOrder.slice(-MOST_MESSAGES)
}
