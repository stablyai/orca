import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import * as z from 'zod'
import {
  orderBotChats,
  type BotChatTreeChat,
  type BotChatTreeRead,
  type BotChatTreeWorker
} from '../../../../src/shared/bots/chat-tree/bot-chat-tree'
import {
  botChatTreeCursor,
  mergeShownFinished
} from '../../../../src/shared/bots/chat-tree/bot-chat-tree-model'
import {
  BotChatSearchResultSchema,
  BotChatTreeReadSchema
} from '../../../../src/shared/bots/chat-tree/bot-chat-tree-schema'
import type { BotChatSearchAsk } from '../../../../src/shared/bots/chats/use-bot-chat-search'
import { startUnrefTimeout } from '../../../../src/shared/timers/unref-timeout'
import {
  type HostMethodReply,
  readHostMethodReply
} from '../../host-screen/sidebar-feed/host-sidebar-feed-operations'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'
import { areStructurallyEqual } from '../../worktree/catalog/structural-equality'

const REPLY_POLL_MS = 3000
const REPLY_POLL_MAX_MS = 12_000
const REPLY_RETRY_MAX_MS = 30_000
const BACKGROUND_REPLY_POLL_MS = 30_000

function minimumReplyPollMs(chats: readonly BotChatTreeChat[]): number {
  let minimum = 0
  for (const chat of chats) {
    if (chat.live !== 'replying') {
      continue
    }
    if (!chat.waitsOnBackground) {
      return REPLY_POLL_MS
    }
    minimum = BACKGROUND_REPLY_POLL_MS
  }
  return minimum
}

const botChatSearchRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bots.chat-search-or-skip',
    method: 'bots.chats.search',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('bot-chat-search', z.unknown().pipe(BotChatSearchResultSchema))
  })
)

export const botChatTreeRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bots.chat-tree-or-skip',
    method: 'bots.chatTree',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('bot-chat-tree', z.unknown().pipe(BotChatTreeReadSchema))
  })
)

async function readTree(
  client: RpcClient,
  botId: string
): Promise<HostMethodReply<BotChatTreeRead>> {
  try {
    const reply = await botChatTreeRead.request(client, { botId })
    return readHostMethodReply(reply, botChatTreeRead.interpret)
  } catch {
    return { kind: 'failed' }
  }
}

export type PhoneBotChatTree = {
  currentReads: number | null
  refreshFailed: boolean
  retry: () => void
} &
  /** Not answered yet: Activity shows a spinner. */
  (
    | { kind: 'loading' }
    /** The first read failed: Activity says so, with Retry. */
    | { kind: 'failed' }
    | {
        kind: 'tree'
        chats: BotChatTreeChat[]
        loadMore: (chatId: string) => void
        /** Asks the host to search every chat and worker. */
        search: BotChatSearchAsk
      }
  )

/** The bot's chats with their workers from the host the route reaches (a paired server's too);
 *  re-read with the route's other reads while `showing`. */
export function usePhoneBotChatTree({
  client,
  botId,
  showing,
  reads = 0,
  followReplies
}: {
  client: RpcClient | null
  botId: string
  showing: boolean
  /** The route's read count: each botsChanged, reconnect or foreground read reads this too. */
  reads?: number
  /** Shared agents can read their chats but do not get bot change events. */
  followReplies?: boolean
}): PhoneBotChatTree {
  // `tree: undefined` until the host answers; null when its first read failed.
  const [read, setRead] = useState<{
    botId: string
    tree: BotChatTreeRead | null | undefined
    client: RpcClient | null
    reads: number
    attempt: number
    failed: boolean
  }>({
    botId,
    tree: undefined,
    client: null,
    reads: -1,
    attempt: -1,
    failed: false
  })
  // Finished workers shown past the host's newest, by chat.
  const [pages, setPages] = useState<{
    botId: string
    byChat: Record<string, BotChatTreeWorker[]>
  }>({ botId, byChat: {} })
  const loading = useRef(new Set<string>())
  const [attempt, setAttempt] = useState(0)
  // Retry shows the spinner again until the host answers.
  const retry = useCallback(() => {
    setRead((shown) => (shown.tree === null ? { ...shown, tree: undefined } : shown))
    setAttempt((count) => count + 1)
  }, [])

  const onScreen = useEffectEvent(() => read)
  const inFlight = useRef<{
    client: RpcClient
    botId: string
    request: ReturnType<typeof readTree>
  } | null>(null)
  useEffect(() => {
    if (!showing || !client) {
      return
    }
    let current = true
    let nextRead: ReturnType<typeof startUnrefTimeout> | undefined
    let delay = REPLY_POLL_MS
    let minimumDelay: number | undefined
    // A failed read keeps what shows; a first one that fails says so.
    const settleFailed = () =>
      setRead((shown) =>
        shown.botId === botId && shown.tree
          ? { ...shown, failed: true }
          : { botId, tree: null, client, reads, attempt, failed: true }
      )
    const refresh = async () => {
      // A shared page can return while its last read is still on the wire.
      const previous = inFlight.current
      if (previous?.client === client && previous.botId === botId) {
        await previous.request
      }
      if (!current) {
        return
      }
      const request = readTree(client, botId)
      if (followReplies !== undefined) {
        inFlight.current = { client, botId, request }
      }
      const answer = await request
      if (inFlight.current?.request === request) {
        inFlight.current = null
      }
      if (!current) {
        return
      }
      const shown = onScreen()
      const sameSource = shown.botId === botId && shown.client === client
      let tree = sameSource ? shown.tree : undefined
      const answered = answer.kind === 'answered' ? answer.value : null
      // Chats already read stay over an answer from a host that can't open its saved ones.
      const keepsShown =
        answered?.chatsUnread && shown.botId === botId && shown.tree && !shown.tree.chatsUnread
      if (answered && !keepsShown) {
        tree = answered
        const failed = tree.chatsUnread === true
        const sameRead = sameSource && shown.reads === reads && shown.attempt === attempt
        if (sameRead && areStructurallyEqual(shown.tree, tree)) {
          if (shown.failed !== failed) {
            setRead({ ...shown, failed })
          }
          delay = Math.min(delay * 2, REPLY_POLL_MAX_MS)
        } else {
          setRead({ botId, tree, client, reads, attempt, failed })
          delay = REPLY_POLL_MS
          minimumDelay = undefined
        }
      } else {
        if (!tree || !shown.failed) {
          settleFailed()
        }
        delay = Math.min(delay * 2, REPLY_RETRY_MAX_MS)
      }
      if (followReplies && answer.kind !== 'unavailable' && tree) {
        minimumDelay ??= minimumReplyPollMs(tree.chats)
        if (minimumDelay > 0) {
          nextRead = startUnrefTimeout(refresh, Math.max(delay, minimumDelay))
        }
      }
    }
    void refresh()
    return () => {
      current = false
      nextRead?.cancel()
    }
  }, [client, botId, showing, reads, attempt, followReplies])

  const tree = read.botId === botId ? read.tree : undefined
  const byChat = pages.botId === botId ? pages.byChat : null
  const chats = useMemo(
    () =>
      tree
        ? orderBotChats(
            tree.chats.map((chat) => {
              const loaded = byChat?.[chat.chatId]
              return loaded
                ? { ...chat, finished: mergeShownFinished(chat.finished, loaded) }
                : chat
            })
          )
        : null,
    [tree, byChat]
  )

  const loadMore = useCallback(
    (chatId: string) => {
      if (!client || !chats || loading.current.has(chatId)) {
        return
      }
      const shown = chats.find((chat) => chat.chatId === chatId)?.finished ?? []
      const last = shown.at(-1)
      loading.current.add(chatId)
      void botChatTreeRead
        .request(client, {
          botId,
          chatId,
          ...(last ? { finishedAfter: botChatTreeCursor(last) } : {})
        })
        .then((reply) => {
          const answer = readHostMethodReply(reply, botChatTreeRead.interpret)
          const page = answer.kind === 'answered' ? answer.value.chats[0] : undefined
          if (!page) {
            return
          }
          setPages((current) => {
            const base = current.botId === botId ? current.byChat : {}
            // What was on screen stays, so a worker finishing between pages never drops one.
            return { botId, byChat: { ...base, [chatId]: [...shown, ...page.finished] } }
          })
        })
        .catch(() => {})
        .finally(() => loading.current.delete(chatId))
    },
    [client, botId, chats]
  )

  const search = useCallback<BotChatSearchAsk>(
    async (query) => {
      if (!client) {
        throw new Error('not_connected')
      }
      const answer = readHostMethodReply(
        await botChatSearchRead.request(client, { botId, query }),
        botChatSearchRead.interpret
      )
      if (answer.kind === 'answered') {
        return answer.value
      }
      throw new Error('search_failed')
    },
    [client, botId]
  )

  const currentReads =
    read.botId === botId &&
    read.client === client &&
    !read.failed &&
    read.attempt === attempt &&
    tree
      ? read.reads
      : null
  const status = { currentReads, refreshFailed: read.botId === botId && read.failed, retry }
  if (chats) {
    return { kind: 'tree', chats, loadMore, search, ...status }
  }
  return tree === undefined ? { kind: 'loading', ...status } : { kind: 'failed', ...status }
}
