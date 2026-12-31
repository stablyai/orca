// Records each bot chat turn's token usage for the bot's prompt cache hit rates (#50919).
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { readAgentSessionRecordStore } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import {
  agentUsageProvider,
  collectChatTurnUsage,
  unavailableAgentUsage
} from '../../usage/agent-window/agent-window-usage'
import { recordProviderSessionIds } from '../../usage/agent-window/agent-window-usage-core'
import { CHAT_RESPONSE_LEDGER_STARTED_AT } from '../../usage/agent-window/chat-response-usage-ledger'
import { writeBotTurnUsage } from '../../runtime/orchestration/db/bot-turn-usage/bot-turn-usage-store'
import { orchestrationReader } from '../../runtime/orchestration/db/reader-worker/orchestration-reader-client'
import type { LastBotTurn } from '../../runtime/orchestration/db/bot-turn-usage/bot-turn-usage-reads'
import { botOfSession } from '../chats/bot-session-tabs'

// Where each chat's last counted turn ended, and the provider session link it ended on; a chat
// dropped from here reads its end back from its rows.
const MAX_CHATS = 4_096
type LastTurn = { endedAt: number; linkId: string | null; providerSessionId: string | null }
const lastTurns = new Map<string, LastTurn>()

function rememberTurn(sessionId: string, turn: LastTurn): void {
  lastTurns.delete(sessionId)
  lastTurns.set(sessionId, turn)
  if (lastTurns.size > MAX_CHATS) {
    const oldest = lastTurns.keys().next().value
    if (oldest !== undefined) {
      lastTurns.delete(oldest)
    }
  }
}

function readLastTurn(
  runtime: OrcaRuntimeService,
  sessionId: string,
  before: number
): Promise<LastBotTurn | null> {
  return orchestrationReader().read(
    runtime.parts.orchestration.getOrchestrationDb(),
    'lastBotTurn',
    {
      sessionId,
      before
    }
  )
}

/** The chat's previous turn from its rows, for one not in memory; undefined when that read failed twice. */
async function readPreviousTurn(
  runtime: OrcaRuntimeService,
  sessionId: string,
  endedAt: number
): Promise<LastBotTurn | null | undefined> {
  try {
    return await readLastTurn(runtime, sessionId, endedAt).catch(() =>
      readLastTurn(runtime, sessionId, endedAt)
    )
  } catch {
    return undefined
  }
}

const WRITE_RETRY_MS = 5_000

type ChatRecord = NonNullable<
  ReturnType<NonNullable<ReturnType<typeof readAgentSessionRecordStore>>['getRecord']>
>

// Turns still being read or written, so a prompt cache read can say it is incomplete.
let unfinishedTurns = 0

/** Whether a bot turn's usage is still being read or waits for its write's retry. */
export function botTurnUsageRecording(): boolean {
  return unfinishedTurns > 0
}

/** A write that fails (a busy database) is tried once more, so the turn is not lost. Resolves once
 *  the turn is written or given up. */
function writeTurn(
  runtime: OrcaRuntimeService,
  turn: Parameters<typeof writeBotTurnUsage>[1]
): Promise<void> {
  try {
    writeBotTurnUsage(runtime.parts.orchestration.getOrchestrationDb(), turn)
    return Promise.resolve()
  } catch {
    return new Promise((resolve) => {
      setTimeout(() => {
        try {
          writeBotTurnUsage(runtime.parts.orchestration.getOrchestrationDb(), turn)
        } catch (error) {
          console.warn('[bots] could not record a bot turn usage', error)
        }
        resolve()
      }, WRITE_RETRY_MS).unref?.()
    })
  }
}

/** A bot automation's run in a chat made for it counts as the run's, not the bot chat's, so never
 *  twice. A run in a chat that had turns before it is left unknown, so its turn counts here. */
function runOwnsChat(
  runtime: OrcaRuntimeService,
  record: Pick<AgentSessionRecord, 'sessionId' | 'createdAt'>,
  from: number
): boolean {
  return runtime.parts.commands.automations
    .listRuns()
    .some(
      (run) =>
        run.chatSessionId === record.sessionId &&
        record.createdAt >= run.createdAt &&
        (run.status === 'dispatching' ||
          run.status === 'dispatched' ||
          (run.startedAt ?? run.createdAt) >= from)
    )
}

// Each chat's latest recording, so its turns look up their boundary and cursor in ending order.
const chatRecordings = new Map<string, Promise<void>>()

/** When a turn ended and its chat's record then, read as it ended. */
export type BotTurnEnd = { endedAt: number; record: ChatRecord | null | undefined }

function readBotTurnEnd(sessionId: string): BotTurnEnd {
  return { endedAt: Date.now(), record: readAgentSessionRecordStore()?.getRecord(sessionId) }
}

export async function recordBotTurnUsage(
  runtime: OrcaRuntimeService,
  sessionId: string,
  turnId: string,
  end: BotTurnEnd = readBotTurnEnd(sessionId)
): Promise<void> {
  const bot = botOfSession(runtime.parts.bots.records, sessionId)
  const { endedAt, record } = end
  if (!bot || !record) {
    return
  }
  // From the turn's end: a queued turn must keep the provider it ran on after the chat switches.
  const provider = agentUsageProvider(record.provider)
  const providerSessionIds = recordProviderSessionIds(record, provider)
  unfinishedTurns += 1
  const recording = (chatRecordings.get(sessionId) ?? Promise.resolve()).then(() =>
    recordTurn(runtime, sessionId, turnId, bot, record, endedAt, provider, providerSessionIds)
  )
  const settled = recording.then(
    () => undefined,
    () => undefined
  )
  chatRecordings.set(sessionId, settled)
  try {
    await recording
  } finally {
    unfinishedTurns -= 1
    if (chatRecordings.get(sessionId) === settled) {
      chatRecordings.delete(sessionId)
    }
  }
}

async function recordTurn(
  runtime: OrcaRuntimeService,
  sessionId: string,
  turnId: string,
  bot: NonNullable<ReturnType<typeof botOfSession>>,
  record: ChatRecord,
  endedAt: number,
  provider: ReturnType<typeof agentUsageProvider>,
  providerSessionIds: readonly string[]
): Promise<void> {
  const session = record.providerHandleChain.at(-1)
  // Read before this turn's end replaces it, then set before awaiting, so the next turn starts here.
  const remembered = lastTurns.get(sessionId)
  const providerSessionId = session?.handle.nativeId ?? null
  rememberTurn(sessionId, { endedAt, linkId: session?.linkId ?? null, providerSessionId })
  const previous = remembered ?? (await readPreviousTurn(runtime, sessionId, endedAt))
  // The window starts just after the previous turn ended, so no response counts twice; the live meters
  // start empty, so never before they did. Unknown when the previous turn could not be read.
  const start =
    previous === undefined
      ? null
      : Math.max(CHAT_RESPONSE_LEDGER_STARTED_AT, (previous?.endedAt ?? -Infinity) + 1)
  const from = start ?? CHAT_RESPONSE_LEDGER_STARTED_AT
  if (runOwnsChat(runtime, record, from)) {
    return
  }
  const usage =
    start === null
      ? unavailableAgentUsage(
          Date.now(),
          provider,
          'scan_failed',
          "Orca could not read where this chat's previous turn ended."
        )
      : provider
        ? await collectChatTurnUsage(record, provider, providerSessionIds, start, endedAt)
        : unavailableAgentUsage(
            Date.now(),
            null,
            'provider_unsupported',
            'This agent does not report usage to Orca yet.'
          )
  // The provider session this turn ran on was known before the turn, so its prompt may be cached;
  // a session the provider made fresh in this turn (a new chat, or a replacement) is a first turn. A
  // link's observedAt moves with its resume point, so the session's own id decides first.
  const resumed =
    session !== undefined &&
    (remembered?.linkId === session.linkId ||
      previous?.providerSessionId === providerSessionId ||
      (!remembered &&
        record.providerHandleChain.some(
          (link) => link.handle.nativeId === providerSessionId && link.observedAt < from
        )))
  await writeTurn(runtime, {
    sessionId,
    turnId,
    botId: bot.id,
    resumed,
    usage,
    endedAt
  })
}
