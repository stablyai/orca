import type { BotChatBaseBuild } from '../chat-tree/bot-chat-tree-base'
import type { Bot } from '../../../shared/bot-types'
import {
  handedAgentRows,
  type BotHandedAgentObservation
} from '../../../shared/bots/work/bot-activity-handed-agents'
import type { BotChatTreeWorker } from '../../../shared/bots/chat-tree/bot-chat-tree'
import type {
  BotChatTreeExtra,
  BotChatTreePlaced
} from '../../../shared/bots/chat-tree/bot-chat-tree-model'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'

/** Retain worker chats for search while listing their dispatches under the originating chat. */
export function partitionWorkerChats<T extends { chatId: string }>(
  chats: readonly T[],
  placed: readonly BotChatTreePlaced[],
  build: Pick<BotChatBaseBuild, 'rootOf' | 'chats'>
): { shown: T[]; hidden: T[] } {
  const workerChats = new Set(
    placed.flatMap(({ dispatch, chatId }) => {
      const own = dispatch.workerSessionId ? build.rootOf(dispatch.workerSessionId) : null
      return own && own !== chatId ? [own] : []
    })
  )
  const starters = new Set(placed.map(({ chatId }) => chatId))
  const shown: T[] = []
  const hidden: T[] = []
  for (const chat of chats) {
    if (
      !build.chats.get(chat.chatId)?.worker &&
      (!workerChats.has(chat.chatId) || starters.has(chat.chatId))
    ) {
      shown.push(chat)
    } else {
      hidden.push(chat)
    }
  }
  return { shown, hidden }
}

/** Origin chat sessions stamped on local workspaces under the bot's home. */
export function readLocalWorkspaceOriginChats(
  runtime: Pick<OrcaRuntimeService, 'requireStore'>,
  bot: Pick<Bot, 'id'>,
  workspaceIds: ReadonlySet<string>
): Record<string, string> {
  const store = runtime.requireStore()
  const originChats: Record<string, string> = {}
  for (const worktreeId of workspaceIds) {
    const owner = store.getWorktreeMeta(worktreeId)?.botOwner
    if (
      owner?.how === 'created' &&
      !owner.released &&
      owner.botId === bot.id &&
      owner.originChatSessionId
    ) {
      originChats[worktreeId] = owner.originChatSessionId
    }
  }
  return originChats
}

/** Resolves a stamped origin chat session to a visible chat id, remapping hidden worker chats to their starter. */
export function createVisibleOriginChatResolver(
  shownChats: readonly { chatId: string }[],
  hiddenWorkerChats: readonly { chatId: string }[],
  placed: readonly { dispatch: { workerSessionId?: string; reassigned?: true }; chatId: string }[],
  rootOf: (sessionId: string) => string
): (sessionId: string) => string | undefined {
  const available = new Set(shownChats.map((chat) => chat.chatId))
  const hidden = new Set(hiddenWorkerChats.map((chat) => chat.chatId))
  const creatorChatByWorker = new Map(
    placed.flatMap(({ dispatch, chatId }) =>
      dispatch.workerSessionId && !dispatch.reassigned
        ? [[rootOf(dispatch.workerSessionId), chatId] as const]
        : []
    )
  )
  return (sessionId) => {
    const root = rootOf(sessionId)
    const visible = hidden.has(root) ? creatorChatByWorker.get(root) : root
    return visible && available.has(visible) && !hidden.has(visible) ? visible : undefined
  }
}

/** Maps stamped local workspace origin sessions to visible chats, remapping hidden worker chats to their starter. */
export function resolveVisibleWorkspaceOriginChats(
  rawOrigins: Readonly<Record<string, string>> | undefined,
  shownChats: readonly { chatId: string }[],
  hiddenWorkerChats: readonly { chatId: string }[],
  placed: readonly { dispatch: { workerSessionId?: string; reassigned?: true }; chatId: string }[],
  rootOf: (sessionId: string) => string
): Record<string, string> | undefined {
  if (!rawOrigins) {
    return undefined
  }
  const resolveOrigin = createVisibleOriginChatResolver(
    shownChats,
    hiddenWorkerChats,
    placed,
    rootOf
  )
  const resolved: Record<string, string> = {}
  let count = 0
  for (const [worktreeId, sessionId] of Object.entries(rawOrigins)) {
    const visible = resolveOrigin(sessionId)
    if (visible) {
      resolved[worktreeId] = visible
      count += 1
    }
  }
  return count > 0 ? resolved : undefined
}

/** Converts handed-over agent observations into chat-tree extras, resolving paired workspace origins. */
export function handedAgentsToExtras(
  handedAgents: readonly BotHandedAgentObservation[],
  placedPanes: ReadonlySet<string>,
  resolveOrigin: (sessionId: string) => string | undefined,
  toWorker: (row: ReturnType<typeof handedAgentRows>[number]) => BotChatTreeWorker
): BotChatTreeExtra[] {
  const originByKey = new Map<string, string>(
    handedAgents.flatMap((agent) => {
      const origin = agent.originChatSessionId
        ? resolveOrigin(agent.originChatSessionId)
        : undefined
      return origin ? [[`agent:${agent.hostId ?? 'local'}:${agent.paneKey}`, origin] as const] : []
    })
  )
  return handedAgentRows(handedAgents.filter((agent) => !placedPanes.has(agent.paneKey))).map(
    (row) => {
      const originChatSessionId = originByKey.get(row.key)
      return {
        worker: toWorker(row),
        settled: false,
        at: row.at,
        ...(originChatSessionId ? { originChatSessionId } : {})
      }
    }
  )
}
