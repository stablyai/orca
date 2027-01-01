// Cleanly retires a bot's idle warm child process(es) so the next turn reloads folder rules, hooks or skills.
import {
  isOrcaSessionId,
  parseOrcaSessionAddress
} from '#shared/agent-session/identity/orca-session-address'
import type { Bot } from '#shared/bot-types'
import { BOT_CHAT_ID_PREFIX } from '#shared/bots/chats/bot-chat-row'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import { botOfHomeWorkspace } from '#shared/bots/workspaces/bot-homes'
import type {
  BotReloadChatOutcome,
  BotReloadChatStatus,
  BotReloadResult
} from '#shared/rpc-contract/bots-rpc-results'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { createChatOrcaSessionIdResolver } from '../../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import {
  readAgentSessionRecordStore,
  resolveLineageRunningSession
} from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { resolveStructuredWorkerIdentityForSession } from '../../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import { InvalidArgumentError } from '../../runtime/rpc/core'
import { isBotBackgroundRun } from '../automations/bot-background-run-records'
import { chatPersonOf } from '../team-share/chat-tab-person'

function normalizeChatId(raw: string): string {
  const trimmed = raw.trim()
  const bare = trimmed.startsWith(BOT_CHAT_ID_PREFIX)
    ? trimmed.slice(BOT_CHAT_ID_PREFIX.length)
    : trimmed
  return parseOrcaSessionAddress(bare) ?? bare
}

function summarizeReloadStatus(chats: readonly BotReloadChatOutcome[]): BotReloadChatStatus {
  if (chats.some((chat) => chat.status === 'deferred')) {
    return 'deferred'
  }
  if (chats.some((chat) => chat.status === 'reloaded')) {
    return 'reloaded'
  }
  return 'notRunning'
}

export async function reloadBotChats(
  runtime: OrcaRuntimeService,
  bot: Bot,
  requestedChatId?: string
): Promise<BotReloadResult> {
  const host = getStructuredAgentSessionHost()
  const store = readAgentSessionRecordStore()
  if (!host || !store) {
    if (requestedChatId) {
      throw new InvalidArgumentError(`${bot.name} has no such chat here.`)
    }
    const chats: BotReloadChatOutcome[] = bot.chatSessionId
      ? [{ chatId: bot.chatSessionId, home: true, status: 'notRunning' }]
      : []
    return { botId: bot.id, bot: bot.name, status: 'notRunning', chats }
  }
  if (host.deps.store.readOnly) {
    throw new Error('Orca cannot reload bots on this computer right now.')
  }
  const bots = runtime.parts.bots.records.list()
  const db = runtime.parts.orchestration.getExistingOrchestrationDb()
  const canonicalSessionId = createChatOrcaSessionIdResolver(store)
  const homeRoot = bot.chatSessionId ? canonicalSessionId(bot.chatSessionId) : null

  const isEligibleOwnerChat = (sessionId: string): boolean => {
    const record = store.getRecord(sessionId)
    if (
      !record ||
      !isOrcaSessionId(sessionId) ||
      !botOfHomeWorkspace([bot], record.location.workspaceId) ||
      isBotBackgroundRun(runtime.parts.bots.lookAround, record) ||
      isBotGroupMemberSession(sessionId) ||
      resolveStructuredWorkerIdentityForSession(sessionId, db)
    ) {
      return false
    }
    return chatPersonOf(runtime, bots, sessionId).starter === 'owner'
  }

  if (requestedChatId !== undefined) {
    const normalized = normalizeChatId(requestedChatId)
    const resolved = isOrcaSessionId(normalized)
      ? resolveLineageRunningSession(store, normalized)
      : null
    if (resolved?.kind !== 'here' || !isEligibleOwnerChat(resolved.sessionId)) {
      throw new InvalidArgumentError(`${bot.name} has no such chat here.`)
    }
    const home = homeRoot !== null && canonicalSessionId(resolved.sessionId) === homeRoot
    const status = await host.reloadSessionChild(resolved.sessionId)
    return {
      botId: bot.id,
      bot: bot.name,
      status,
      chats: [{ chatId: resolved.sessionId, home, status }]
    }
  }

  const targetIds: { chatId: string; home: boolean }[] = []
  const seen = new Set<string>()
  if (bot.chatSessionId) {
    const resolvedHome = isOrcaSessionId(bot.chatSessionId)
      ? resolveLineageRunningSession(store, bot.chatSessionId)
      : null
    const homeId = resolvedHome?.kind === 'here' ? resolvedHome.sessionId : bot.chatSessionId
    targetIds.push({ chatId: homeId, home: true })
    seen.add(homeId)
  }
  const activeCandidates = new Set([...host.loadedSessionIds(), ...host.startingSessionIds()])
  for (const sessionId of activeCandidates) {
    if (seen.has(sessionId) || !isEligibleOwnerChat(sessionId)) {
      continue
    }
    const home = homeRoot !== null && canonicalSessionId(sessionId) === homeRoot
    targetIds.push({ chatId: sessionId, home })
    seen.add(sessionId)
  }

  const chats: BotReloadChatOutcome[] = []
  for (const target of targetIds) {
    const status = await host.reloadSessionChild(target.chatId)
    chats.push({ chatId: target.chatId, home: target.home, status })
  }
  return {
    botId: bot.id,
    bot: bot.name,
    status: summarizeReloadStatus(chats),
    chats
  }
}
