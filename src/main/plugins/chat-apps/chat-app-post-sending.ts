import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import type {
  ChatDone,
  ChatMessageAt,
  ChatOutgoing
} from '#shared/plugins/workers/plugin-chat-protocol'
import type { PluginChatConnection } from '../workers/parent-process/plugin-worker-chat-connections'
import { placeNow } from './chat-app-answer-rows'
import { threadAround } from './chat-app-file-posts'
import type { ChatAppInboxAccount } from './chat-app-inbox'
import type { ChatAppStateStore } from './chat-app-state-store'

export type ChatAppOpen = { account: ChatAppInboxAccount; connection: PluginChatConnection }

export type ChatAppSending = {
  state: ChatAppStateStore
  /** One post at a time in each chat, also of two conversations. */
  chats: Map<string, Promise<void>>
  isOpen: (open: ChatAppOpen) => boolean
  now?: () => number
}

const GROWN = 'Somebody joined this chat of two, so what was private stays in Orca.'

/** One post, to where its conversation is now. `before`: right before it goes, when no other post
 *  of the chat is under way; false keeps it. `alone`: without the question and its thread, which
 *  are gone. `sentTo`: the thread it went to. Null when it did not go, also because the connection
 *  is over. */
export async function sendInChat(
  { state, chats, isOpen, now = Date.now }: ChatAppSending,
  open: ChatAppOpen,
  externalId: string,
  post: Pick<ChatOutgoing, 'id' | 'text' | 'tags' | 'working' | 'files' | 'buttons'>,
  options: {
    replyTo?: ChatMessageAt
    joins?: true
    thread?: string
    alone?: true
    before?: () => Promise<boolean>
  }
): Promise<(ChatDone & { chat: string; alone?: true; sentTo?: string }) | null> {
  const { account, connection } = open
  const { replyTo, joins, before } = options
  const isOver = () => !isOpen(open)
  const mayGo = async () => !isOver() && (!before || (await before()))
  const attempt = async () => {
    if (!(await mayGo())) {
      return null
    }
    // Asked only now: the post before may have opened it. In a chat of two it is that answer's own.
    const place = placeNow(state, externalId, options.thread)
    const { chat, kind } = place
    if (kind === 'direct' && state.hasGrown(account.id, chat)) {
      return { kind: 'never' as const, why: 'refused' as const, text: GROWN, chat }
    }
    const thread = options.alone ? options.thread : place.thread
    // A message of before the chat got its new id is not there any more.
    const asked = replyTo?.chat === chat ? replyTo.message : place.root
    const question = options.alone || kind === 'direct' ? undefined : asked
    const { id, text, tags, working, files, buttons } = post
    const plain = {
      id,
      chat,
      text,
      ...(tags ? { tags } : {}),
      ...(working ? { working } : {}),
      ...(files ? { files } : {}),
      ...(buttons ? { buttons } : {})
    }
    const sent: { chat: string; sentTo?: string; alone?: true } = { chat, sentTo: thread }
    const result = await connection.send({
      ...plain,
      ...(thread ? { thread } : {}),
      ...(question ? { replyTo: question } : {})
    })
    const isGone = result.kind === 'never' && result.why === 'gone' && (thread || question)
    if (!isGone || working || isOver()) {
      return { ...result, ...sent }
    }
    // What allowed it may be over since the first one.
    if (!(await mayGo())) {
      return null
    }
    // Somebody may still wait for it, so it goes into the chat by itself.
    return { ...(await connection.send(plain)), chat, sentTo: undefined, alone: true as const }
  }
  // A "working" post waits for nothing, and nothing waits for it.
  const { home, kind, isChain } = placeNow(state, externalId)
  const queue = post.working ? post.id : `${account.id}:${home}`
  return runKeyedSerializedOperation(chats, queue, async () => {
    let result = await attempt()
    const isElsewhere = () => result && result.chat !== state.chatNow(account.id, home)
    // It ends, as a group can only move so many times.
    while (result?.kind === 'moved' && isElsewhere()) {
      result = await attempt()
    }
    if (result?.kind === 'moved') {
      // To a chat that is not the same one, as far as Orca can tell.
      return { ...result, kind: 'never', why: 'refused' }
    }
    if (result?.kind !== 'done') {
      return result
    }
    state.posted(account.id, result.sentAt)
    // Out of its thread it goes on as a chain: whoever answers it has no other way back.
    if (joins && (isChain || ((result.alone || options.alone) && kind === 'thread'))) {
      if (result.id) {
        state.take(account.id, result.chat, result.id, externalId, now())
      }
      const around = threadAround(result)
      if (around && around !== result.sentTo) {
        state.threadOpened(account.id, home, around, externalId)
      }
    }
    return result
  })
}
