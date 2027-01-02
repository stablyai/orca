import { useCallback, useMemo, useRef, useState } from 'react'
import {
  BOT_WORK_KINDS,
  type BotChangeKind
} from '../../../../../shared/bots/core/bot-change-scope'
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
  type BotChatTreeChat,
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
const chatTreeRead = createBotHostRead(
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
  loadMore: (chatId: string, onRead?: (ok: boolean) => void) => void
  /** Whether the chats have been read. */
  state: BotHostReadState
  /** The chats are the last good read after a refresh failed, or only what the host knows without its saved ones. */
  refreshFailed: boolean
  /** A read landed since this surface opened: the chats aren't only the kept ones. */
  landed: boolean
  /** Pending host changes can hold a sidebar fold even if the next read is identical. */
  changes: BotChatChanges | null
  retry: () => void
}

/** Finished workers shown past the host's newest, by chat; kept per surface, so each steps on its own. */
type Chat = BotChatTreeRead['chats'][number]
type LoadedPage = { rows: BotChatTreeWorker[]; total?: number; limit?: number }
type LoadedPages = { botKey: string; byChat: Record<string, LoadedPage> }

// Reuse a continuous prefix only if the overlap accounts for every new completion.
// Otherwise restart at the host's first page, never after a gap in the history.
function continuousPage(chat: Chat, loaded?: LoadedPage) {
  if (!loaded || loaded.total === undefined) {
    return loaded
  }
  const added = chat.finishedTotal - loaded.total
  const overlap = chat.finished.slice(added)
  if (
    added < 0 ||
    !overlap.length ||
    !overlap.every(
      (row, i) => row.key === loaded.rows[i]?.key && row.settledAt === loaded.rows[i]?.settledAt
    )
  ) {
    return undefined
  }
  if (!added) {
    return loaded
  }
  const limit = loaded.limit ?? loaded.rows.length
  const rows = [...chat.finished.slice(0, added), ...loaded.rows.slice(0, limit - added)]
  return { rows, total: chat.finishedTotal, limit }
}

// Keep overlapping pages in step with the latest read before rendering any rows.
function reconcilePages(stored: LoadedPages['byChat'], read?: BotChatTreeRead | null) {
  if (!read || read.workerDetailsUnavailable || read.chatsUnread || !Object.keys(stored).length) {
    return stored
  }
  let next = stored
  for (const chat of read.chats) {
    const old = stored[chat.chatId]
    const updated = continuousPage(chat, old)
    if (updated !== old) {
      if (next === stored) {
        next = { ...stored }
      }
      if (updated) {
        next[chat.chatId] = updated
      } else {
        delete next[chat.chatId]
      }
    }
  }
  return next
}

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
  const stored = pages.botKey === botKey ? pages.byChat : NO_PAGES
  const byChat = useMemo(() => reconcilePages(stored, read), [stored, read])
  if (byChat !== stored) {
    setPages({ botKey, byChat })
  }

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
        // Shared with them and not opened yet.
        const isNew = chat.unseen === true && chat.sharedWith !== undefined
        return {
          ...chat,
          // The host can't see this client's acks, so unread is read against them here.
          unread:
            isNew || (turnDone ? (ackOf.get(turnDone.paneKey) ?? 0) < turnDone.at : chat.unread),
          ...(loaded
            ? {
                finished: mergeShownFinished(chat.finished, loaded.rows, runningKeys)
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
    (chatId: string, onRead?: (ok: boolean) => void) => {
      if (!hostId || !botId || loading.current.has(chatId)) {
        onRead?.(false)
        return
      }
      const shown = chats.find((chat) => chat.chatId === chatId)?.finished ?? []
      const first = read?.chats.find((chat) => chat.chatId === chatId)
      const total = onRead ? first?.finishedTotal : undefined
      const last = shown.at(-1)
      loading.current.add(chatId)
      let advanced = false
      void callBotRpc({ hostId }, 'bots.chatTree', {
        botId,
        chatId,
        ...(last ? { finishedAfter: botChatTreeCursor(last) } : {})
      })
        .then(({ chats: [page], workerDetailsUnavailable, chatsUnread }) => {
          // Keep the previous cursor for retry instead of caching fallback rows as complete.
          if (onRead && (workerDetailsUnavailable || chatsUnread)) {
            return
          }
          if (total !== undefined && page && page.finishedTotal !== total) {
            retry()
            return
          }
          if (!page || !page.finished.some((w) => !shown.some((row) => row.key === w.key))) {
            return
          }
          advanced = true
          setPages((current) => {
            const base = current.botKey === botKey ? current.byChat : {}
            const rows = [...shown, ...page.finished]
            const limit = Math.max(rows.length, shown.length + CHAT_TREE_CAPS.step)
            return { botKey, byChat: { ...base, [chatId]: { rows, total, limit } } }
          })
        })
        .catch((error: unknown) => {
          console.error('Failed to read more of a bot chat:', error)
        })
        .finally(() => {
          loading.current.delete(chatId)
          onRead?.(advanced)
        })
    },
    [hostId, botId, botKey, chats, read, retry]
  )

  return {
    chats,
    workspaceChats: read?.workspaceChats ?? NO_WORKSPACES,
    ...(read?.workspaceChatsByHost ? { workspaceChatsByHost: read.workspaceChatsByHost } : {}),
    ...(read?.workspaceTasks ? { workspaceTasks: read.workspaceTasks } : {}),
    loadMore,
    state,
    refreshFailed: refreshFailed || read?.chatsUnread === true,
    ...(read?.workerDetailsUnavailable ? { workerDetailsUnavailable: true as const } : {}),
    ...(read?.delegationsUnavailable ? { delegationsUnavailable: true as const } : {}),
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

const ONE_CHAT_KINDS: readonly BotChangeKind[] = ['bot', 'chats']

/** One chat of a shared bot, by the session its tab shows; null for a bot shared with nobody. Renders for
 *  that chat alone, and takes the list another surface already follows as it is. */
export function useBotChatOfSession(bot: Bot | null, sessionId: string): BotChatTreeChat | null {
  const shared = bot?.shareViewer || bot?.shares?.length ? bot : null
  const select = useCallback(
    (read: BotChatTreeRead) =>
      read.chats.find((chat) => chat.chatId === sessionId || chat.liveSessionId === sessionId) ??
      null,
    [sessionId]
  )
  return useBotHostRead(chatTreeRead, shared, select, ONE_CHAT_KINDS, false)
}

export const readBotChats = (bot: Bot) => chatTreeRead.snapshot(botRefKey(bot))?.chats ?? []
