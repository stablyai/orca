// Records each bot chat turn's token usage for the bot's prompt cache hit rates (#50919).
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { readAgentSessionRecordStore } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { collectChatTurnUsage } from '../usage/agent-window/agent-window-usage'
import { CHAT_RESPONSE_LEDGER_STARTED_AT } from '../usage/agent-window/chat-response-usage-ledger'
import { writeBotTurnUsage } from '../runtime/orchestration/db/bot-turn-usage/bot-turn-usage-store'
import { orchestrationReader } from '../runtime/orchestration/db/reader-worker/orchestration-reader-client'
import { botOfSession } from './bot-session-tabs'

// Where each chat's last counted turn ended; a chat dropped from here reads it back from its rows.
const MAX_CHATS = 4_096
const lastTurnEndedAt = new Map<string, number>()

function rememberTurnEnd(sessionId: string, endedAt: number): void {
  lastTurnEndedAt.delete(sessionId)
  lastTurnEndedAt.set(sessionId, endedAt)
  if (lastTurnEndedAt.size > MAX_CHATS) {
    const oldest = lastTurnEndedAt.keys().next().value
    if (oldest !== undefined) {
      lastTurnEndedAt.delete(oldest)
    }
  }
}

/** The turn's window starts just after the chat's previous turn ended, so no response counts twice;
 *  the live meters start empty, so never before they did. */
async function turnStart(runtime: OrcaRuntimeService, sessionId: string): Promise<number> {
  const remembered =
    lastTurnEndedAt.get(sessionId) ??
    (await orchestrationReader()
      .read(runtime.getOrchestrationDb(), 'botTurnLastEndedAt', { sessionId })
      .catch(() => null))
  return Math.max(CHAT_RESPONSE_LEDGER_STARTED_AT, (remembered ?? -Infinity) + 1)
}

/** A bot automation's run in a chat made for it counts as the run's, not the bot chat's, so never
 *  twice. A run in a chat that had turns before it is left unknown, so its turn counts here. */
function runOwnsChat(
  runtime: OrcaRuntimeService,
  record: Pick<AgentSessionRecord, 'sessionId' | 'createdAt'>,
  from: number
): boolean {
  return runtime
    .listAutomationRuns()
    .some(
      (run) =>
        run.chatSessionId === record.sessionId &&
        record.createdAt >= run.createdAt &&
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
  const known = lastTurnEndedAt.get(sessionId)
  rememberTurnEnd(sessionId, endedAt)
  const from =
    known === undefined
      ? await turnStart(runtime, sessionId)
      : Math.max(CHAT_RESPONSE_LEDGER_STARTED_AT, known + 1)
  if (runOwnsChat(runtime, record, from)) {
    return
  }
  const usage = await collectChatTurnUsage(sessionId, from, endedAt)
  // The provider session this turn ran on was known before the turn, so its prompt may be cached;
  // a session the provider made fresh in this turn (a new chat, or a replacement) is a first turn.
  const session = record.providerHandleChain.at(-1)
  writeBotTurnUsage(runtime.getOrchestrationDb(), {
    sessionId,
    turnId,
    botId: bot.id,
    resumed: session !== undefined && session.observedAt < from,
    usage,
    endedAt
  })
}
