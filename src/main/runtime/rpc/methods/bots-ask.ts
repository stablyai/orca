// `bots.ask`: synchronous one-shot prompt against an existing bot in an isolated background session.
import type { Bot } from '../../../../shared/bot-types'
import { OWNER_ACTS_FOR } from '../../../../shared/bots/bot-acts-for'
import {
  BOT_ASK_DEFAULT_TIMEOUT_MS,
  BOT_ASK_MAX_TIMEOUT_MS,
  type BotAskResult
} from '../../../../shared/bots/bot-ask-result'
import {
  AGENT_READ_MAX_LIMIT,
  type AgentReadEntry,
  type AgentSendChatTarget,
  type AgentWaitVerdict
} from '../../../../shared/agent-conversations/agent-conversation-contracts'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionSendBodyFingerprint } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { BotAsk } from '../../../../shared/rpc-contract/bots-params'
import { startBotSession } from '../../../bots/bot-chat-session'
import { LOOK_AROUND_REFUSAL } from '../../../bots/bot-look-around-policy'
import { withoutBotHandover } from '../../../bots/bot-side-chat-handover'
import { requireStructuredHostUnlessShuttingDown } from '../../../bots/hosts/bot-structured-host'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { deleteOrcaChat } from '../../../native-chat/chat-deletion/orca-chat-delete'
import { watchAgentSend } from '../../agent-conversations/agent-conversation-wait'
import { mintAgentSessionOperationId } from '../../orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import { sendAgentTurn } from '../../orchestration/turn-delivery/send-agent-turn'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { defineMethod, InvalidArgumentError, notShared, type RpcContext } from '../core'
import { botNamed, namedOrCallerBot } from './bots-caller-bot'
import { structuredCallerFor } from './structured-sessions/creation/structured-agent-session-gate'

function resolveTargetBot(
  params: { bot?: string; botId?: string; callerSessionId?: string },
  context: RpcContext
): { bot: Bot; caller?: string } {
  const { runtime } = context
  if (params.botId) {
    const bot = runtime.bots.list().find((entry) => entry.id === params.botId)
    if (!bot) {
      throw new InvalidArgumentError(`Unknown bot: ${params.botId}`)
    }
    return {
      bot,
      caller: context.pairedDeviceId === undefined ? params.callerSessionId : undefined
    }
  }
  return params.bot
    ? { bot: botNamed(runtime, params.bot), caller: undefined }
    : namedOrCallerBot(params, context)
}

function extractReplyAndError(entries: readonly AgentReadEntry[]): {
  reply: string | null
  error: string | undefined
} {
  let reply: string | null = null
  let error: string | undefined
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]
    if (reply === null && entry.kind === 'message' && entry.role === 'assistant') {
      reply = entry.text
    } else if (error === undefined && entry.kind === 'error') {
      error = entry.text
    }
    if (reply !== null && error !== undefined) {
      break
    }
  }
  return { reply, error }
}

async function resolveSessionModel(
  host: StructuredAgentSessionHost,
  sessionId: string,
  fallbackModel?: string
): Promise<string | null> {
  const storedModel = host.deps.store.getConversation(sessionId)?.options?.model
  if (storedModel) {
    return storedModel
  }
  const liveOptions = await host.readOptions(sessionId).catch(() => null)
  return liveOptions?.current.model ?? fallbackModel ?? null
}

function timedOutMessage(verdict: Extract<AgentWaitVerdict, { status: 'timed_out' }>): string {
  const blocked = verdict.blockedOn
    ? `, waiting for a ${verdict.blockedOn === 'permission' ? 'permission response' : 'question answer'}`
    : ''
  return `Timed out while ${verdict.stage}${blocked}`
}

async function cleanUpEphemeralSession(
  runtime: OrcaRuntimeService,
  botId: string,
  sessionId: string
): Promise<boolean> {
  try {
    const deletion = await withoutBotHandover(botId, () => deleteOrcaChat(runtime, sessionId))
    return deletion.outcome === 'deleted'
  } catch (error) {
    console.warn('[bots.ask] failed to delete ephemeral session', error)
    return false
  }
}

function verdictResult(
  bot: Bot,
  ephemeral: boolean,
  sessionId: string,
  provider: string,
  model: string | null,
  verdict: AgentWaitVerdict,
  reply: string | null,
  journalError: string | undefined
): Omit<BotAskResult, 'cleanedUp'> {
  const reportedSessionId = ephemeral ? null : sessionId
  if (verdict.status === 'done') {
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

export const BOT_ASK_METHOD = defineMethod({
  name: 'bots.ask',
  ...notShared('workspace'),
  callers: { phone: 'refused', teammate: 'refused' },
  params: BotAsk,
  handler: async (params, context): Promise<BotAskResult> => {
    const { runtime } = context
    runtime.bots.assertEnabled()
    const { bot, caller } = resolveTargetBot(params, context)
    const asking =
      caller ?? (context.pairedDeviceId === undefined ? params.callerSessionId : undefined)
    if (asking && runtime.lookAround?.botOfLook(asking)) {
      throw new InvalidArgumentError(LOOK_AROUND_REFUSAL)
    }
    const ephemeral = params.ephemeral === true
    const timeoutMs = Math.min(
      params.timeoutMs ?? BOT_ASK_DEFAULT_TIMEOUT_MS,
      BOT_ASK_MAX_TIMEOUT_MS
    )
    const sessionId = await startBotSession(runtime, bot, {
      background: true,
      actsFor: { actsFor: [...OWNER_ACTS_FOR] },
      refuseDuringShutdown: true
    })
    let sessionAlive = true
    const cleanup = async (): Promise<boolean> => {
      if (!sessionAlive) {
        return true
      }
      const deleted = await cleanUpEphemeralSession(runtime, bot.id, sessionId)
      if (deleted) {
        sessionAlive = false
      }
      return deleted
    }
    try {
      const host = await requireStructuredHostUnlessShuttingDown(runtime)
      const conversation = await host.conversation(sessionId)
      const fence = host.deps.store.requireWritableRecord(sessionId).lease.runtimeFence
      const epoch = conversation.journal.cursor().epoch
      const body: AgentJournalMessageItem = {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: params.prompt }]
      }
      const operationId = mintAgentSessionOperationId(Date.now())
      const callerKey = structuredCallerFor(context).callerKey
      const sendOutcome = await sendAgentTurn({
        kind: 'structured-session',
        host,
        sessionId,
        callerKey,
        admissionOnly: true,
        turn: {
          body,
          operationId,
          expectedRuntimeFence: fence,
          expectedEpoch: epoch,
          delivery: 'now',
          personsMessage: true
        }
      })
      const provider = host.deps.store.getConversation(sessionId)?.provider ?? bot.agent
      const model = await resolveSessionModel(host, sessionId, bot.launch?.model)
      if (sendOutcome.kind === 'refused') {
        const cleanedUp = await cleanup()
        return {
          bot: bot.name,
          botId: bot.id,
          ephemeral,
          sessionId: cleanedUp ? null : sessionId,
          status: 'refused',
          outcome: null,
          reply: null,
          provider,
          model,
          error: sendOutcome.refusal.message || sendOutcome.refusal.code,
          ...(ephemeral ? { cleanedUp } : {})
        }
      }
      const chatTarget: AgentSendChatTarget = {
        sessionId,
        operationId,
        fingerprint: agentSessionSendBodyFingerprint(sessionId, body),
        commandFingerprint: sendOutcome.commandFingerprint,
        epoch,
        fence
      }
      const verdict = await watchAgentSend(host, chatTarget, callerKey, timeoutMs, context.signal)
      let reply: string | null = null
      let journalError: string | undefined
      if (verdict.status === 'done') {
        await host.flushStreamedEvents(sessionId, true).catch(() => undefined)
        const page = await host.reads.agentReadPage(sessionId, AGENT_READ_MAX_LIMIT)
        const extracted = extractReplyAndError(page.entries)
        reply = extracted.reply
        journalError = extracted.error
      }
      const resolvedModel = await resolveSessionModel(host, sessionId, model ?? undefined)
      const base = verdictResult(
        bot,
        ephemeral,
        sessionId,
        provider,
        resolvedModel,
        verdict,
        reply,
        journalError
      )
      if (!ephemeral) {
        return base
      }
      const cleanedUp = await cleanup()
      return {
        ...base,
        sessionId: cleanedUp ? null : sessionId,
        cleanedUp
      }
    } finally {
      if (ephemeral && sessionAlive) {
        await cleanup()
      }
    }
  }
})
