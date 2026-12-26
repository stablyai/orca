import type { Bot } from '../../../../shared/bot-types'
import { BOT_ASK_CLIENT_GRACE_MS, type BotAskResult } from '../../../../shared/bots/bot-ask-result'
import type {
  AgentReadEntry,
  AgentWaitVerdict
} from '../../../../shared/agent-conversations/agent-conversation-contracts'
import {
  beforeDeadline,
  DEADLINE_PASSED,
  monotonicNow
} from '../../../../shared/concurrency/deadline-settle-notifier'
import { withoutBotHandover } from '../../../bots/runs/bot-side-chat-handover'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { deleteOrcaChat } from '../../../native-chat/chat-deletion/orca-chat-delete'
import type { OrcaRuntimeService } from '../../orca-runtime'

// Reserve part of BOT_ASK_CLIENT_GRACE_MS for RPC serialization so cleanup timeouts return BotAskResult first.
export const BOT_ASK_CLEANUP_MARGIN_MS = 1_000
const BOT_ASK_CLEANUP_MAX_WAIT_MS = BOT_ASK_CLIENT_GRACE_MS - BOT_ASK_CLEANUP_MARGIN_MS

export function extractBotAskReplyAndError(entries: readonly AgentReadEntry[]): {
  reply: string | null
  error: string | undefined
  replyUnreadable: string | undefined
} {
  let reply: string | null = null
  let error: string | undefined
  let replyUnreadable: string | undefined
  let replyChecked = false
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]
    if (!replyChecked && entry.kind === 'message') {
      if (entry.role === 'assistant') {
        replyChecked = true
        if (entry.shortened) {
          replyUnreadable =
            'Assistant reply was shortened because it exceeded the history page byte budget.'
        } else {
          reply = entry.text
        }
      } else if (entry.role === 'system' && entry.shortened) {
        replyChecked = true
        replyUnreadable =
          entry.text ||
          'Assistant reply exceeded the history page byte budget and could not be read.'
      }
    } else if (error === undefined && entry.kind === 'error') {
      error = entry.text
    }
    if (replyChecked && error !== undefined) {
      break
    }
  }
  return { reply, error, replyUnreadable }
}

export async function resolveBotAskSessionModel(
  host: StructuredAgentSessionHost,
  sessionId: string,
  fallbackModel?: string
): Promise<string | null> {
  const storedModel = host.deps.store.getConversation(sessionId)?.options?.model
  if (storedModel) {
    return storedModel
  }
  const liveOptions = await host.mutations.readOptions(sessionId).catch(() => null)
  return liveOptions?.current.model ?? fallbackModel ?? null
}

function timedOutMessage(verdict: Extract<AgentWaitVerdict, { status: 'timed_out' }>): string {
  const blocked = verdict.blockedOn
    ? `, waiting for a ${verdict.blockedOn === 'permission' ? 'permission response' : 'question answer'}`
    : ''
  return `Timed out while ${verdict.stage}${blocked}`
}

export async function cleanUpBoundedEphemeralBotSession(
  runtime: OrcaRuntimeService,
  botId: string,
  sessionId: string,
  rpcDeadlineAt: number,
  onDeleted: () => void
): Promise<boolean> {
  const remainingRpcMs = rpcDeadlineAt - monotonicNow() - BOT_ASK_CLEANUP_MARGIN_MS
  const budgetMs = Math.max(0, Math.min(BOT_ASK_CLEANUP_MAX_WAIT_MS, remainingRpcMs))
  const attempt = withoutBotHandover(botId, () => deleteOrcaChat(runtime, sessionId))
    .then((deletion) => {
      const deleted = deletion.outcome === 'deleted'
      if (deleted) {
        onDeleted()
      }
      return deleted
    })
    .catch((error: unknown) => {
      console.warn('[bots.ask] failed to delete ephemeral session', error)
      return false
    })
  if (budgetMs === 0) {
    void attempt
    return false
  }
  const settled = await beforeDeadline(attempt, monotonicNow() + budgetMs)
  return settled !== DEADLINE_PASSED && settled
}

export function buildBotAskVerdictResult(
  bot: Bot,
  ephemeral: boolean,
  sessionId: string,
  provider: string,
  model: string | null,
  verdict: AgentWaitVerdict,
  reply: string | null,
  journalError: string | undefined,
  replyUnreadable: string | undefined
): Omit<BotAskResult, 'cleanedUp'> {
  const reportedSessionId = ephemeral ? null : sessionId
  if (verdict.status === 'done') {
    if (verdict.outcome === 'success' && (reply === null || replyUnreadable !== undefined)) {
      return {
        bot: bot.name,
        botId: bot.id,
        ephemeral,
        sessionId: reportedSessionId,
        status: 'error',
        outcome: null,
        reply: null,
        provider,
        model,
        error: replyUnreadable ?? 'Completed turn produced no readable assistant reply'
      }
    }
    const error =
      verdict.outcome === 'success'
        ? undefined
        : (journalError ?? (verdict.outcome === 'cancellation' ? 'Turn cancelled' : 'Turn failed'))
    return {
      bot: bot.name,
      botId: bot.id,
      ephemeral,
      sessionId: reportedSessionId,
      status: 'done',
      outcome: verdict.outcome,
      reply,
      provider,
      model,
      ...(error ? { error } : {})
    }
  }
  if (verdict.status === 'timed_out') {
    return {
      bot: bot.name,
      botId: bot.id,
      ephemeral,
      sessionId: reportedSessionId,
      status: 'timed_out',
      outcome: null,
      reply: null,
      provider,
      model,
      error: timedOutMessage(verdict)
    }
  }
  if (verdict.status === 'refused') {
    return {
      bot: bot.name,
      botId: bot.id,
      ephemeral,
      sessionId: reportedSessionId,
      status: 'refused',
      outcome: null,
      reply: null,
      provider,
      model,
      error: verdict.message ?? verdict.reason
    }
  }
  return {
    bot: bot.name,
    botId: bot.id,
    ephemeral,
    sessionId: reportedSessionId,
    status: 'error',
    outcome: null,
    reply: null,
    provider,
    model,
    error: verdict.reason
  }
}
