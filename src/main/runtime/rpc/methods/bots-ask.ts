// `bots.ask`: synchronous one-shot prompt against an existing bot in an isolated background session.
import { randomUUID } from 'node:crypto'
import type { Bot } from '#shared/bot-types'
import { OWNER_ACTS_FOR } from '#shared/bots/access/bot-acts-for'
import {
  BOT_ASK_CLIENT_GRACE_MS,
  BOT_ASK_DEFAULT_TIMEOUT_MS,
  BOT_ASK_MAX_TIMEOUT_MS,
  type BotAskResult
} from '#shared/bots/bot-ask-result'
import {
  AGENT_READ_MAX_LIMIT,
  type AgentSendChatTarget
} from '#shared/agent-conversations/agent-conversation-contracts'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { structuredAgentSessionPayloadFingerprint } from '#shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { agentSessionSendBodyFingerprint } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  isAbortSignalReason,
  waitForPromiseWithSignal
} from '#shared/concurrency/abort-signal-reason'
import {
  beforeDeadline,
  DEADLINE_PASSED,
  monotonicNow
} from '#shared/concurrency/deadline-settle-notifier'
import { BotAsk } from '#shared/rpc-contract/bots-params'
import { startBotSession } from '../../../bots/chats/bot-chat-session'
import { LOOK_AROUND_REFUSAL } from '../../../bots/bot-look-around-policy'
import { requireStructuredHostUnlessShuttingDown } from '../../../bots/hosts/bot-structured-host'
import { deleteOrcaChat } from '../../../native-chat/chat-deletion/orca-chat-delete'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import {
  readAgentSendVerdict,
  watchAgentSend
} from '../../agent-conversations/agent-conversation-wait'
import { mintAgentSessionOperationId } from '../../orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import { sendAgentTurn } from '../../orchestration/turn-delivery/send-agent-turn'
import { defineMethod, InvalidArgumentError, notShared, type RpcContext } from '../core'
import {
  buildBotAskVerdictResult,
  cleanUpBoundedEphemeralBotSession,
  extractBotAskReplyAndError,
  resolveBotAskSessionModel
} from './bots-ask-result'
import { botNamed, namedOrCallerBot } from './bots/access/caller-bot'
import { structuredCallerFor } from './structured-sessions/creation/structured-agent-session-gate'

class BotAskCancelledBeforeAdmissionError extends Error {}

async function stopAdmittedBotAskTurn(
  host: StructuredAgentSessionHost,
  callerKey: string,
  sessionId: string,
  fallbackFence: number
): Promise<void> {
  try {
    const currentFence =
      host.deps.store.getRecord(sessionId)?.lease.runtimeFence ?? fallbackFence
    await host.mutations.cancel(
      { callerKey },
      {
        envelope: {
          sessionId,
          clientOperationId: mintAgentSessionOperationId(Date.now()),
          expectedRuntimeFence: currentFence,
          payloadFingerprint: structuredAgentSessionPayloadFingerprint({
            method: 'agentSession.cancel',
            sessionId,
            fields: {}
          })
        }
      }
    )
  } catch {
    // Session may already be closing or removed; cleanup or caller still proceeds.
  }
}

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

export const BOT_ASK_METHOD = defineMethod({
  name: 'bots.ask',
  ...notShared('workspace'),
  callers: { phone: 'refused', teammate: 'refused' },
  params: BotAsk,
  handler: async (params, context): Promise<BotAskResult> => {
    const startedAt = monotonicNow()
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
    const waitDeadlineAt = startedAt + timeoutMs
    const rpcDeadlineAt = startedAt + timeoutMs + BOT_ASK_CLIENT_GRACE_MS
    const allocatedSessionId = randomUUID()
    let sessionId: string = allocatedSessionId
    let sessionAlive = true
    let cleanupSettled = false
    const cleanup = async (): Promise<boolean> => {
      if (!sessionAlive) {
        cleanupSettled = true
        return true
      }
      const deleted = await cleanUpBoundedEphemeralBotSession(
        runtime,
        sessionId,
        rpcDeadlineAt,
        () => {
          sessionAlive = false
        }
      )
      cleanupSettled = true
      return deleted
    }
    const abortedBeforeDispatchResult = async (
      provider: string,
      model: string | null,
      error = 'Request cancelled before prompt dispatch'
    ): Promise<BotAskResult> => {
      const cleanedUp = ephemeral ? await cleanup() : false
      return {
        bot: bot.name,
        botId: bot.id,
        ephemeral,
        sessionId: ephemeral ? (cleanedUp ? null : sessionId) : sessionId,
        status: 'error',
        outcome: null,
        reply: null,
        provider,
        model,
        error,
        ...(ephemeral ? { cleanedUp } : {})
      }
    }
    try {
      const startPromise = startBotSession(runtime, bot, {
        sessionId: allocatedSessionId,
        background: true,
        actsFor: { actsFor: [...OWNER_ACTS_FOR] },
        refuseDuringShutdown: true
      })
      void startPromise.catch(() => undefined)
      const cleanUpLateStartedSession = (cleanedUp: boolean): void => {
        if (!ephemeral || cleanedUp) {
          return
        }
        void startPromise.then(
          (lateSessionId) =>
            deleteOrcaChat(runtime, lateSessionId, { skipBotHandover: true }).catch(
              () => undefined
            ),
          () => undefined
        )
      }
      let startedSessionId: string | typeof DEADLINE_PASSED
      try {
        startedSessionId = await beforeDeadline(
          waitForPromiseWithSignal(startPromise, context.signal),
          waitDeadlineAt
        )
      } catch (error) {
        if (isAbortSignalReason(context.signal, error)) {
          const result = await abortedBeforeDispatchResult(bot.agent, bot.launch?.model ?? null)
          cleanUpLateStartedSession(result.cleanedUp === true)
          return result
        }
        throw error
      }
      if (startedSessionId === DEADLINE_PASSED) {
        const cleanedUp = ephemeral ? await cleanup() : false
        cleanUpLateStartedSession(cleanedUp)
        return {
          bot: bot.name,
          botId: bot.id,
          ephemeral,
          sessionId: ephemeral ? (cleanedUp ? null : sessionId) : sessionId,
          status: 'timed_out',
          outcome: null,
          reply: null,
          provider: bot.agent,
          model: bot.launch?.model ?? null,
          error: 'Timed out while starting session',
          ...(ephemeral ? { cleanedUp } : {})
        }
      }
      sessionId = startedSessionId
      if (context.signal?.aborted) {
        return await abortedBeforeDispatchResult(bot.agent, bot.launch?.model ?? null)
      }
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
      if (context.signal?.aborted) {
        const provider = host.deps.store.getConversation(sessionId)?.provider ?? bot.agent
        const model = await resolveBotAskSessionModel(host, sessionId, bot.launch?.model)
        return await abortedBeforeDispatchResult(provider, model)
      }
      let sendOutcome: Awaited<ReturnType<typeof sendAgentTurn>>
      try {
        sendOutcome = await sendAgentTurn({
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
            personsMessage: true,
            admitting: () => {
              if (context.signal?.aborted) {
                throw new BotAskCancelledBeforeAdmissionError()
              }
            }
          }
        })
      } catch (error) {
        if (error instanceof BotAskCancelledBeforeAdmissionError) {
          const provider = host.deps.store.getConversation(sessionId)?.provider ?? bot.agent
          const model = await resolveBotAskSessionModel(host, sessionId, bot.launch?.model)
          return await abortedBeforeDispatchResult(provider, model)
        }
        throw error
      }
      const provider = host.deps.store.getConversation(sessionId)?.provider ?? bot.agent
      const model = await resolveBotAskSessionModel(host, sessionId, bot.launch?.model)
      if (context.signal?.aborted) {
        if (sendOutcome.kind !== 'refused') {
          await stopAdmittedBotAskTurn(host, callerKey, sessionId, fence)
        }
        return await abortedBeforeDispatchResult(
          provider,
          model,
          sendOutcome.kind === 'refused'
            ? 'Request cancelled before prompt dispatch'
            : 'Request cancelled after prompt dispatch'
        )
      }
      if (sendOutcome.kind === 'refused') {
        const cleanedUp = ephemeral ? await cleanup() : false
        return {
          bot: bot.name,
          botId: bot.id,
          ephemeral,
          sessionId: ephemeral ? (cleanedUp ? null : sessionId) : sessionId,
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
      const remainingWaitMs = Math.max(0, waitDeadlineAt - monotonicNow())
      let verdict =
        remainingWaitMs > 0
          ? await watchAgentSend(host, chatTarget, callerKey, remainingWaitMs, context.signal)
          : await readAgentSendVerdict(host, chatTarget, true, context.signal).catch(() => ({
              status: 'unproven' as const,
              reason: 'unread' as const
            }))
      if (
        verdict.status === 'unproven' &&
        verdict.reason === 'unread' &&
        !context.signal?.aborted &&
        monotonicNow() >= waitDeadlineAt
      ) {
        verdict = await readAgentSendVerdict(host, chatTarget, true, context.signal).catch(
          () => verdict
        )
      }
      if (context.signal?.aborted) {
        await stopAdmittedBotAskTurn(host, callerKey, sessionId, fence)
        return await abortedBeforeDispatchResult(
          provider,
          model,
          'Request cancelled while waiting for reply'
        )
      }
      let reply: string | null = null
      let journalError: string | undefined
      let replyUnreadable: string | undefined
      if (verdict.status === 'done') {
        await host.flushStreamedEvents(sessionId, true).catch(() => undefined)
        const page = await host.reads.agentReadPage(sessionId, AGENT_READ_MAX_LIMIT)
        const extracted = extractBotAskReplyAndError(page.entries)
        reply = extracted.reply
        journalError = extracted.error
        replyUnreadable = extracted.replyUnreadable
      }
      const resolvedModel = await resolveBotAskSessionModel(host, sessionId, model ?? undefined)
      const base = buildBotAskVerdictResult(
        bot,
        ephemeral,
        sessionId,
        provider,
        resolvedModel,
        verdict,
        reply,
        journalError,
        replyUnreadable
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
      if (ephemeral && sessionAlive && !cleanupSettled) {
        await cleanup()
      }
    }
  }
})
