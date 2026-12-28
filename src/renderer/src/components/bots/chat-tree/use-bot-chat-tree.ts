import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { BOT_WORK_KINDS } from '../../../../../shared/bots/core/bot-change-scope'
import { useShallow } from '@/store/shallow'
import { useAppStore } from '@/store'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import { botRefKey, callBotRpc } from '@/lib/bot-hosts'
import type { Bot } from '../../../../../shared/bot-types'
import {
  CHAT_TREE_CAPS,
  botOwnChatTree,
  orderBotChats,
  type BotChatTreeRead,
  type BotChatTreeWorker
} from '../../../../../shared/bots/chat-tree/bot-chat-tree'
import {
  botChatTreeCursor,
  mergeShownFinished
} from '../../../../../shared/bots/chat-tree/bot-chat-tree-model'
import { shownRowCount } from '../../../../../shared/list-overflow'
import { ellipsizeCodeUnits } from '../../../../../shared/text/surrogate-safe-text-slice'
import { copyUtf16SuffixToOwnedString } from '../../../../../shared/text/owned-utf16-suffix'
import {
  createBotHostRead,
  useBotHostRead,
  watchBotHostRead,
  type BotHostReadState
} from '../hosts/use-bot-host-read'
import { useBotHostReadState } from '../hosts/use-bot-host-read-state'
import {
  useBotChatChanges,
  watchChatTreeRead,
  type BotChatChanges
} from '../sidebar/use-bot-chat-changes'
import { sharedBotHostOf } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { withViewerChatTabs } from '../../../../../shared/bots/sidebar/bot-sidebar-chat-groups'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'

/** Work changes come in bursts, so reads start at most this often. */
const CHAT_TREE_MIN_READ_GAP_MS = 1000
const KEPT_CHAT_TREES = 20
const KEPT_COMPACT_CHAT_TREES = 64
const COMPACT_WORKER_SUMMARY_MAX = 160

function compactChatTreeWorker(worker: BotChatTreeWorker): BotChatTreeWorker {
  if (!worker.summary || worker.summary.length <= COMPACT_WORKER_SUMMARY_MAX) {
    return worker
  }
  const summary = ellipsizeCodeUnits(worker.summary, COMPACT_WORKER_SUMMARY_MAX - 1)
  return { ...worker, summary: copyUtf16SuffixToOwnedString(summary, summary.length) }
}

function compactChatTreeForKeep(read: BotChatTreeRead): BotChatTreeRead {
  return {
    ...read,
    chats: read.chats.map((chat) => {
      const count = shownRowCount(chat.finishedTotal, CHAT_TREE_CAPS.finishedShown)
      const finished = chat.finished.slice(0, count).map(compactChatTreeWorker)
      return finished.length === chat.finished.length &&
        finished.every((worker, index) => worker === chat.finished[index])
        ? chat
        : { ...chat, finished }
    })
  }
}

// One read per bot for the panel and the sidebar alike; kept, so unfolding a bot again shows its chats at once.
const chatTreeRead = createBotHostRead<BotChatTreeRead>(
  'bots.chatTree',
  (result: BotChatTreeRead) => result,
  'Failed to read bot chats:',
  BOT_WORK_KINDS,
  CHAT_TREE_MIN_READ_GAP_MS,
  KEPT_CHAT_TREES,
  {
    watchWholeRead: watchChatTreeRead,
    compactForKeep: compactChatTreeForKeep,
    compactKeepLimit: KEPT_COMPACT_CHAT_TREES
  }
)

export type BotChatTree = BotChatTreeRead & {
  /** Reads the chat's next 8 finished workers onto its list. */
  loadMore: (chatId: string) => void
  /** Whether the chats have been read. */
  state: BotHostReadState
  /** The chats are the last good read after a refresh failed. */
  refreshFailed: boolean
  /** A read landed since this surface opened: the chats aren't only the kept ones. */
  landed: boolean
  /** Pending host changes can hold a sidebar fold even if the next read is identical. */
  changes: BotChatChanges | null
  retry: () => void
}

/** Finished workers shown past the host's newest, by chat; kept per surface, so each steps on its own. */
type LoadedPages = { botKey: string; byChat: Record<string, BotChatTreeWorker[]> }

const NO_WORKSPACES: Record<string, string> = {}
const NO_PAGES: LoadedPages['byChat'] = {}

function createTurnAcksSelector(turnPanes: readonly string[]) {
  let values: number[] = []
  return ({ acknowledgedAgentsByPaneKey: marks }: AppState) => {
    for (let i = 0; i < turnPanes.length; i++) {
      if (!Object.is(values[i], marks[turnPanes[i]] ?? 0)) {
        values = turnPanes.map((paneKey) => marks[paneKey] ?? 0)
        break
      }
    }
    return values
  }
}

/** The bot's chats with their workers, from its host (a paired server's too); empty until read.
 *  Pass null to read nothing, for a surface that shows no chats (a folded bot, say). */
const NO_TABS: string[] = []

export function useBotChatTree(bot: Bot | null): BotChatTree {
  const read = useBotHostRead(chatTreeRead, bot)
  const { state, refreshFailed, landed, retry } = useBotHostReadState(chatTreeRead, bot)
  const changes = useBotChatChanges(bot, chatTreeRead)
  // Only this bot's finished turns' acks, so focusing a pane elsewhere doesn't re-render it.
  const turnPanes = useMemo(
    () => (read?.chats ?? []).flatMap((chat) => (chat.turnDone ? [chat.turnDone.paneKey] : [])),
    [read]
  )
  const selectAcks = useMemo(() => createTurnAcksSelector(turnPanes), [turnPanes])
  const acks = useAppStore(selectAcks)
  // A shared agent's host lists its owner's tabs; this window's own say which of this account's
  // chats have one.
  const sharedHome =
    bot && sharedBotHostOf(bot.hostId) ? folderWorkspaceKey(bot.folderWorkspaceId) : null
  const localTabs = useAppStoreFields(
    ['unifiedTabsByWorktree'],
    useShallow((s) =>
      sharedHome
        ? (s.unifiedTabsByWorktree[sharedHome] ?? []).flatMap((tab) =>
            tab.contentType === 'agent-session' && tab.entityId ? [tab.entityId] : []
          )
        : NO_TABS
    )
  )
  const botKey = bot ? botRefKey(bot) : ''
  const [pages, setPages] = useState<LoadedPages>({ botKey, byChat: {} })
  const byChat = pages.botKey === botKey ? pages.byChat : NO_PAGES

  const chats = useMemo(() => {
    const ackOf = new Map(turnPanes.map((paneKey, index) => [paneKey, acks[index] ?? 0]))
    const entries = sharedHome
      ? withViewerChatTabs(read?.chats ?? [], new Set(localTabs))
      : (read?.chats ?? [])
    const runningKeys = Object.keys(byChat).length
      ? new Set(entries.flatMap((chat) => chat.running.map((worker) => worker.key)))
      : undefined
    return orderBotChats(
      entries.map((chat) => {
        const loaded = byChat[chat.chatId]
        const { turnDone } = chat
        return {
          ...chat,
          // The host can't see this client's acks, so unread is read against them here.
          unread: turnDone ? (ackOf.get(turnDone.paneKey) ?? 0) < turnDone.at : chat.unread,
          ...(loaded
            ? {
                finished: mergeShownFinished(chat.finished, loaded, runningKeys)
              }
            : {})
        }
      })
    )
  }, [read, byChat, turnPanes, acks, sharedHome, localTabs])
  const loading = useRef(new Set<string>())

  const hostId = bot?.hostId ?? null
  const botId = bot?.id ?? null
  const loadMore = useCallback(
    (chatId: string) => {
      if (!hostId || !botId || loading.current.has(chatId)) {
        return
      }
      const shown = chats.find((chat) => chat.chatId === chatId)?.finished ?? []
      const last = shown.at(-1)
      loading.current.add(chatId)
      void callBotRpc<BotChatTreeRead>({ hostId }, 'bots.chatTree', {
        botId,
        chatId,
        ...(last ? { finishedAfter: botChatTreeCursor(last) } : {})
      })
        .then(({ chats: [page] }) => {
          if (!page) {
            return
          }
          setPages((current) => {
            const base = current.botKey === botKey ? current.byChat : {}
            // What was on screen stays, so a worker finishing between pages never drops one.
            return { botKey, byChat: { ...base, [chatId]: [...shown, ...page.finished] } }
          })
        })
        .catch((error: unknown) => console.error('Failed to read more of a bot chat:', error))
        .finally(() => loading.current.delete(chatId))
    },
    [hostId, botId, botKey, chats]
  )

  return {
    chats,
    workspaceChats: read?.workspaceChats ?? NO_WORKSPACES,
    ...(read?.workspaceChatsByHost ? { workspaceChatsByHost: read.workspaceChatsByHost } : {}),
    ...(read?.workspaceTasks ? { workspaceTasks: read.workspaceTasks } : {}),
    loadMore,
    state,
    refreshFailed,
    landed,
    changes,
    retry
  }
}

/** The bot's chats as its own lists show them (Chats tab, sidebar, chat picker), group room sessions'
 *  workers under Home Chat (`botOwnChatTree`). What needs the owner reads `useBotChatTree`. */
export function useBotOwnChatTree(bot: Bot | null): BotChatTree {
  const tree = useBotChatTree(bot)
  const own = useMemo(
    () =>
      botOwnChatTree({
        chats: tree.chats,
        workspaceChats: tree.workspaceChats,
        workspaceChatsByHost: tree.workspaceChatsByHost
      }),
    [tree.chats, tree.workspaceChats, tree.workspaceChatsByHost]
  )
  return own.chats === tree.chats ? tree : { ...tree, ...own }
}

export const readBotChats = (bot: Bot) => chatTreeRead.snapshot(botRefKey(bot))?.chats ?? []

/** Every listed bot's chat tree at once, for a surface that picks among several bots. Each is read
 *  and followed as `useBotChatTree` does, without a hook per bot, so the bot count may change. */
export function useBotChatTreeReads(bots: readonly Bot[]): (BotChatTreeRead | null)[] {
  const subscribe = useCallback(
    (listener: () => void) => {
      const stops = bots.map((bot) => chatTreeRead.subscribe(bot, listener))
      return () => {
        for (const stop of stops) {
          stop()
        }
      }
    },
    [bots]
  )
  const held = useRef<{ bots: readonly Bot[]; reads: (BotChatTreeRead | null)[] } | null>(null)
  const getSnapshot = useCallback(() => {
    const reads = bots.map((bot) => chatTreeRead.snapshot(botRefKey(bot)))
    const current = held.current
    if (current?.bots === bots && current.reads.every((read, index) => read === reads[index])) {
      return current.reads
    }
    held.current = { bots, reads }
    return reads
  }, [bots])
  const reads = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  useEffect(() => {
    const stops = bots.map((bot) => {
      chatTreeRead.request(bot)
      return watchBotHostRead(chatTreeRead, bot)
    })
    return () => {
      for (const stop of stops) {
        stop()
      }
    }
  }, [bots])
  return reads
}
