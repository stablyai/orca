// Records each bot chat turn's token usage for the bot's prompt cache hit rates (#50919).
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { readAgentSessionRecordStore } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { collectChatTurnUsage } from '../usage/agent-window/agent-window-usage'
import { CHAT_RESPONSE_LEDGER_STARTED_AT } from '../usage/agent-window/chat-response-usage-ledger'
import { writeBotTurnUsage } from '../runtime/orchestration/db/bot-turn-usage/bot-turn-usage-store'
import { botOfSession } from './bot-session-tabs'

const MAX_CHATS = 512
const lastTurnEndedAt = new Map<string, number>()

function takeTurnStart(sessionId: string, now: number): number {
  // The live meters start empty, so a chat's first turn seen here counts from their start.
  const from = lastTurnEndedAt.get(sessionId) ?? CHAT_RESPONSE_LEDGER_STARTED_AT
  lastTurnEndedAt.delete(sessionId)
  lastTurnEndedAt.set(sessionId, now)
  if (lastTurnEndedAt.size > MAX_CHATS) {
    const oldest = lastTurnEndedAt.keys().next().value
    if (oldest !== undefined) {
      lastTurnEndedAt.delete(oldest)
    }
  }
  return from
}

/** A bot automation's run in this chat counts as the run's, not the bot chat's, so never twice. */
function runInChat(runtime: OrcaRuntimeService, sessionId: string, from: number): boolean {
  return runtime
    .listAutomationRuns()
    .some(
      (run) =>
        run.chatSessionId === sessionId &&
        (run.status === 'dispatching' ||
          run.status === 'dispatched' ||
          (run.startedAt ?? run.createdAt) >= from)
    )
}

export async function recordBotTurnUsage(
  runtime: OrcaRuntimeService,
  sessionId: string,
  turnId: string
): Promise<void> {
  const bot = botOfSession(runtime.bots, sessionId)
  const record = readAgentSessionRecordStore()?.getRecord(sessionId)
  if (!bot || !record) {
    return
  }
  const endedAt = Date.now()
  const from = takeTurnStart(sessionId, endedAt)
  if (runInChat(runtime, sessionId, from)) {
    return
  }
  const usage = await collectChatTurnUsage(sessionId, from, endedAt)
  writeBotTurnUsage(runtime.getOrchestrationDb(), {
    sessionId,
    turnId,
    botId: bot.id,
    // The chat's provider session existed before this turn, so its prompt may be cached.
    resumed: record.createdAt < from,
    usage,
    endedAt
  })
}
