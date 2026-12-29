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
import { readSessionParties } from '../runtime/orchestration/addressing/session-party-reader'
import { orchestrationReader } from '../runtime/orchestration/db/reader-worker/orchestration-reader-client'
import { structuredWorkerProcessIncarnation } from '../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-incarnation'
import { readBotChats } from '../runtime/rpc/methods/bots/chats/chat-list'
import { runtimeBotChats } from './chats/bot-chat-session'
import { botDispatches } from './work/bot-chat-dispatches'
import { projectServerOwnedWorker } from './work/bot-work-server-owned-worker'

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

  const ownerHomeRow =
    chatRows.find((row) => row.homeOf === 'owner' && !row.closed) ??
    chatRows.find((row) => row.homeOf === 'owner')
  const homeChatSessionId = ownerHomeRow?.id ?? current.chatSessionId ?? null
  const homeChatAddress = homeChatSessionId ? formatAddress(homeChatSessionId) : null

  const workers = await readBotMappedWorkers(runtime, current, chats)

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

async function readBotMappedWorkers(
  runtime: OrcaRuntimeService,
  bot: Bot,
  chats: readonly BotSessionChatMapping[]
): Promise<BotSessionWorkerMapping[]> {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const store = readAgentSessionRecordStore()
  const rootOf = createCanonicalOrcaSessionResolver(store)
  const homeKey = folderWorkspaceKey(bot.folderWorkspaceId)

  const creatorSessions = new Set<string>()
  const creatorPanes = new Set<string>()
  const sessionToChat = new Map<string, string>()
  const paneToChat = new Map<string, string>()
  const chatRoots = new Set<string>()
  const candidateSessionIds = new Set<string>()
  for (const chat of chats) {
    candidateSessionIds.add(chat.sessionId)
    candidateSessionIds.add(chat.chatId)
  }
  if (bot.chatSessionId) {
    candidateSessionIds.add(bot.chatSessionId)
  }
  const workspaceRecords = store
    ? (store.listRecordsInWorkspace?.(homeKey) ?? store.listRecords()).filter(
        (record) => record.location.workspaceId === homeKey && isOrcaSessionId(record.sessionId)
      )
    : []
  for (const record of workspaceRecords) {
    if (isOrcaSessionId(record.sessionId)) {
      candidateSessionIds.add(record.sessionId)
      candidateSessionIds.add(rootOf(record.sessionId))
    }
  }

  const candidateIds = [...candidateSessionIds]
  const parties = readSessionParties(db, candidateIds)
  const settledWorkerIds = new Set(
    db.dispatchLookup
      .latestSettledAssignments(candidateIds)
      .map((row) => row.assignee_orca_session_id)
  )
  const isWorkerSession = (sessionId: string): boolean => {
    if (!isOrcaSessionId(sessionId)) {
      return false
    }
    const processIncarnation = structuredWorkerProcessIncarnation(sessionId)
    return (
      settledWorkerIds.has(sessionId) ||
      parties.dispatchLookup.hasRecordedStructuredWorkerSession(sessionId, processIncarnation) ||
      parties.workerTerminals.getWorkerTerminalResourceByProcessIncarnation(processIncarnation) !==
        undefined ||
      db.dispatchLookup.getActiveDispatchForIdentity(
        formatOrcaSessionAddress(sessionId),
        chatPaneKey(sessionId)
      ) !== undefined
    )
  }

  const registerSession = (sessionId: string, chatId: string): void => {
    if (isWorkerSession(sessionId) || isWorkerSession(chatId)) {
      return
    }
    creatorSessions.add(sessionId)
    sessionToChat.set(sessionId, chatId)
    const pane = chatPaneKey(sessionId)
    creatorPanes.add(pane)
    paneToChat.set(pane, chatId)
  }

  for (const chat of chats) {
    if (isWorkerSession(chat.sessionId) || isWorkerSession(chat.chatId)) {
      continue
    }
    chatRoots.add(chat.chatId)
    registerSession(chat.sessionId, chat.chatId)
  }
  if (bot.chatSessionId) {
    const root = isOrcaSessionId(bot.chatSessionId) ? rootOf(bot.chatSessionId) : bot.chatSessionId
    chatRoots.add(root)
    registerSession(bot.chatSessionId, root)
  }
  for (const record of workspaceRecords) {
    // Exclude worker sessions living in the bot home workspace so nested dispatches keep their originating chat.
    if (!isOrcaSessionId(record.sessionId)) {
      continue
    }
    const root = rootOf(record.sessionId)
    if (!chatRoots.has(root)) {
      continue
    }
    registerSession(record.sessionId, root)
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

  const remoteIds = [
    ...new Set(placed.flatMap((entry) => (entry.serverEnvironmentId ? [entry.id] : [])))
  ]
  const remoteRowsById = new Map(
    (remoteIds.length > 0
      ? await orchestrationReader().read(db, 'serverOwnedWorkerRows', { dispatchIds: remoteIds })
      : []
    ).map((row) => [row.dispatch_id, row])
  )

  return placed
    .map((entry): BotSessionWorkerMapping => {
      const remoteRow = remoteRowsById.get(entry.id)
      if (remoteRow) {
        const projected = projectServerOwnedWorker(remoteRow, null)
        const taskRow = db.tasks.getTask(remoteRow.task_id)
        const status = projected.state === 'working' ? 'running' : projected.state
        return {
          dispatchId: entry.id,
          taskId: remoteRow.task_id,
          runId: taskRow?.run_id ?? null,
          chatId: entry.chatId,
          workerSessionId: entry.workerSessionId ?? null,
          title: projected.title || entry.title || null,
          status,
          settled: projected.state !== 'working' && projected.state !== 'unverifiable',
          failed: projected.state === 'failed',
          agent: projected.agent ?? entry.agent ?? null,
          worktreeId: entry.worktreeId ?? null,
          host: entry.hostEnvironmentId ?? entry.serverEnvironmentId ?? remoteRow.environment_id,
          at: entry.at ?? null
        }
      }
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
          dispatchRow?.status ?? (entry.failed ? 'failed' : entry.settled ? 'stopped' : 'running'),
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
