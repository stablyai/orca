// Dual-end (Web <-> Orca native window) session and worker mapping projection for a bot.
// Uses the exact same BotChats and BotDispatchPlacement sources as Orca's native Bot Chat Tree.
import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '#shared/agent-session/identity/orca-session-address'
import type { Bot } from '#shared/bot-types'
import type {
  BotSessionChatMapping,
  BotSessionMapping,
  BotSessionWorkerMapping,
  BotTrustedSummary
} from '#shared/bots/bot-trusted-app'
import { chatPaneKey } from '#shared/agent-session/view/structured-agent-session-projection'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { createCanonicalOrcaSessionResolver } from '../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import { readAgentSessionRecordStore } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { readBotChats } from '../runtime/rpc/methods/bots/chats/chat-list'
import { runtimeBotChats } from './chats/bot-chat-session'
import { botDispatches } from './work/bot-chat-dispatches'

export function toBotTrustedSummary(bot: Bot): BotTrustedSummary {
  return {
    id: bot.id,
    name: bot.name,
    agent: bot.agent,
    folder: bot.folder,
    folderWorkspaceId: bot.folderWorkspaceId,
    avatar: bot.avatar,
    paused: bot.paused,
    chatSessionId: bot.chatSessionId
  }
}

export async function buildBotSessionMapping(
  runtime: OrcaRuntimeService,
  bot: Bot,
  options?: { ensureHomeChat?: boolean }
): Promise<{ bot: Bot; sessionMapping: BotSessionMapping }> {
  let current = bot
  if (options?.ensureHomeChat) {
    try {
      await runtimeBotChats(runtime).ensure(bot.id, 'owner')
      current = runtime.parts.bots.records.list().find((entry) => entry.id === bot.id) ?? current
    } catch (error) {
      // Do not fail binding creation if the native chat host is unavailable in headless/minimal environments.
      console.warn('[bots] could not pre-create Home Chat for trusted app bot:', error)
    }
  }

  const formatAddress = (id: string): string =>
    isOrcaSessionId(id) ? formatOrcaSessionAddress(id) : `orca_session_id:${id}`

  const chatRows = await readBotChats(runtime, current, null, true)
  const chats: BotSessionChatMapping[] = chatRows.map((row) => ({
    chatId: row.id,
    sessionId: row.id,
    address: formatAddress(row.id),
    title: row.title,
    home: row.home,
    closed: row.closed,
    lastActivityAt: row.lastActivityAt
  }))

  const homeRow =
    chats.find((entry) => entry.home && !entry.closed) ?? chats.find((entry) => entry.home)
  const homeChatSessionId = homeRow?.sessionId ?? current.chatSessionId ?? null
  const homeChatAddress = homeChatSessionId ? formatAddress(homeChatSessionId) : null

  const workers = readBotMappedWorkers(runtime, current, chats)

  return {
    bot: current,
    sessionMapping: {
      botId: current.id,
      botAddress: `bot:${current.name}`,
      folderWorkspaceKey: folderWorkspaceKey(current.folderWorkspaceId),
      homeChatSessionId,
      homeChatAddress,
      chats,
      workers
    }
  }
}

function readBotMappedWorkers(
  runtime: OrcaRuntimeService,
  bot: Bot,
  chats: readonly BotSessionChatMapping[]
): BotSessionWorkerMapping[] {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const store = readAgentSessionRecordStore()
  const rootOf = createCanonicalOrcaSessionResolver(store)
  const homeKey = folderWorkspaceKey(bot.folderWorkspaceId)

  const creatorSessions = new Set<string>()
  const creatorPanes = new Set<string>()
  const sessionToChat = new Map<string, string>()
  const paneToChat = new Map<string, string>()

  const registerSession = (sessionId: string, chatId: string): void => {
    creatorSessions.add(sessionId)
    sessionToChat.set(sessionId, chatId)
    const pane = chatPaneKey(sessionId)
    creatorPanes.add(pane)
    paneToChat.set(pane, chatId)
  }

  for (const chat of chats) {
    registerSession(chat.sessionId, chat.chatId)
  }
  if (bot.chatSessionId) {
    const root = isOrcaSessionId(bot.chatSessionId) ? rootOf(bot.chatSessionId) : bot.chatSessionId
    registerSession(bot.chatSessionId, root)
  }
  if (store) {
    const workspaceRecords = store.listRecordsInWorkspace?.(homeKey) ?? store.listRecords()
    for (const record of workspaceRecords) {
      if (record.location.workspaceId !== homeKey || !isOrcaSessionId(record.sessionId)) {
        continue
      }
      registerSession(record.sessionId, rootOf(record.sessionId))
    }
  }

  if (creatorSessions.size === 0 && creatorPanes.size === 0) {
    return []
  }

  const placed = botDispatches(
    db,
    (sessionId) => sessionToChat.get(sessionId) ?? null,
    (paneKey) => paneToChat.get(paneKey) ?? null,
    { orcaSessionIds: [...creatorSessions], paneKeys: [...creatorPanes] }
  )

  return placed
    .map((entry): BotSessionWorkerMapping => {
      const dispatchRow = db.dispatches.getDispatchContextById(entry.id)
      const taskRow = dispatchRow ? db.tasks.getTask(dispatchRow.task_id) : undefined
      return {
        dispatchId: entry.id,
        taskId: dispatchRow?.task_id ?? null,
        runId: dispatchRow?.run_id ?? taskRow?.run_id ?? null,
        chatId: entry.chatId,
        workerSessionId: entry.workerSessionId ?? dispatchRow?.assignee_orca_session_id ?? null,
        title: entry.title ?? null,
        status:
          dispatchRow?.status ??
          (entry.failed ? 'failed' : entry.settled ? 'completed' : 'running'),
        settled: entry.settled,
        failed: entry.failed,
        agent: entry.agent ?? null,
        worktreeId: entry.worktreeId ?? null,
        host: entry.hostEnvironmentId ?? entry.serverEnvironmentId ?? 'local',
        at: entry.at ?? null
      }
    })
    .sort((a, b) => (b.at ?? 0) - (a.at ?? 0))
}
