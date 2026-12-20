import type { Bot } from '../../shared/bot-types'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import { untrustedContent } from '../../shared/quoted-text-fence'
import { redactSecretLike } from '../../shared/crash-reporting/crash-report-redaction'
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'
import type {
  TurnEndedRows,
  TurnEndedVerdict
} from '../native-chat/agent-session-wire/structured-agent-session-turn-context'
import { getPluginServiceForRpc } from '../runtime/rpc/methods/plugins/plugin-rpc-slots'
import { isUntaggedUserMessage } from './bot-turn-rows'
import type { BotTurnContext } from './bot-turn-context-types'
import { createMemoryRetainer, type RetainResult } from './bot-plugin-memory-retains'
import {
  botMemoryChatScopeAllowsProvider,
  providerSupportsSharedChannelIsolation,
  unknownBotMemoryChatScope,
  type BotMemoryChatScope
} from '../../shared/bots/bot-memory-chat-scope'

function privateMemoryText(message: AgentJournalMessageItem): string | null {
  if (
    !isUntaggedUserMessage(message) ||
    message.typedBy?.by !== 'host' ||
    message.asker ||
    message.automationRun ||
    message.quoted?.length ||
    message.blocks.some((block) => block.type !== 'text')
  ) {
    return null
  }
  const text = message.blocks
    .flatMap((block) => (block.type === 'text' ? [block.text] : []))
    .join('\n')
    .trim()
  return text ? sliceAtCodeUnitLimit(redactSecretLike(text), 8000) : null
}

function chatMemoryText(message: AgentJournalMessageItem): string | null {
  const hostTyped = isUntaggedUserMessage(message) && message.typedBy?.by === 'host'
  const connector = message.origin === 'connector' && Boolean(message.asker)
  if (
    message.role !== 'user' ||
    (!hostTyped && !connector) ||
    message.from ||
    message.memorySource ||
    message.automationRun ||
    message.quoted?.length ||
    message.blocks.some((block) => block.type !== 'text')
  ) {
    return null
  }
  const text = message.blocks
    .flatMap((block) => (block.type === 'text' ? [block.text] : []))
    .join('\n')
    .trim()
  return text ? sliceAtCodeUnitLimit(redactSecretLike(text), 8000) : null
}

type BotLookup = (id: string) => Bot | undefined
export type BotMemoryChatScopeLookup = (botId: string, sessionId: string) => BotMemoryChatScope
type ReadItems = (since: number | null) => Promise<TurnEndedRows>

const RECALL_TIMEOUT_MS = 1_500
// A sent retain may have committed and has no idempotency key.
const RETRYABLE_RETAIN_CODES = new Set(['rate_limited', 'conflict'])

function retryableRetainError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return false
  }
  if (error.code === 'unavailable') {
    return !('dispatched' in error && error.dispatched === true)
  }
  return typeof error.code === 'string' && RETRYABLE_RETAIN_CODES.has(error.code)
}

function bindProvider(
  botId: string,
  sessionId: string,
  botById: BotLookup,
  context: BotTurnContext,
  chatScopeOf: BotMemoryChatScopeLookup
) {
  const bot = botById(botId)
  const key = bot?.memoryPlugin
  if (!bot || !key) {
    return null
  }
  const service = getPluginServiceForRpc()
  const plugin = service?.findApprovedPlugin(key)
  if (
    !plugin ||
    !service ||
    plugin.manifest.manifestVersion !== 2 ||
    plugin.manifest.execution !== 'trusted-worker' ||
    !plugin.manifest.botMemoryProvider ||
    !plugin.manifest.main
  ) {
    return null
  }
  const supportsSharedChannel = providerSupportsSharedChannelIsolation(plugin.manifest)
  const scope = safeScope(chatScopeOf, botId, sessionId)
  if (!botMemoryChatScopeAllowsProvider(scope, supportsSharedChannel)) {
    return null
  }
  const allowedScope = (): BotMemoryChatScope | null => {
    const liveBot = botById(botId)
    if (!liveBot || liveBot.memoryPlugin !== key || liveBot.chatSessionId !== bot.chatSessionId) {
      return null
    }
    const live = safeScope(chatScopeOf, botId, sessionId)
    if (!botMemoryChatScopeAllowsProvider(live, supportsSharedChannel)) {
      return null
    }
    if (
      live.chatVisibility === 'private-home' &&
      (liveBot.chatSessionId !== sessionId ||
        Boolean(liveBot.shares?.length) ||
        liveBot.members.length > 0)
    ) {
      return null
    }
    return live
  }
  const currentScope = (): BotMemoryChatScope | null => {
    if (context.botIdForSession(sessionId) !== botId) {
      return null
    }
    if (getPluginServiceForRpc() !== service || service.findApprovedPlugin(key) !== plugin) {
      return null
    }
    const live = allowedScope()
    return live && live.chatVisibility === scope.chatVisibility ? live : null
  }
  const current = () => currentScope() !== null
  const workerFor = async (deadline: number) => {
    if (!current()) {
      return null
    }
    const remaining = deadline - Date.now()
    if (remaining <= 0) {
      return null
    }
    const worker = await withTimeout(service.eventDelivery.ensureWorker(plugin), remaining, null)
    if (
      !worker ||
      !current() ||
      Date.now() >= deadline ||
      typeof worker.memoryTurn !== 'function'
    ) {
      return null
    }
    return worker.memoryTurn.bind(worker)
  }
  const recall = async (text: string, deadline: number): Promise<string | null> => {
    const memoryTurn = await workerFor(deadline)
    const remaining = deadline - Date.now()
    const turnScope = memoryTurn && remaining > 0 ? currentScope() : null
    if (!memoryTurn || remaining <= 0 || !turnScope) {
      return null
    }
    try {
      const result = await memoryTurn('beforeTurn', botId, text, remaining, turnScope)
      return result.status === 'handled' ? result.note : null
    } catch {
      return null
    }
  }
  const retain = async (text: string, deadline: number): Promise<RetainResult> => {
    if (!current()) {
      return 'stopped'
    }
    const remaining = deadline - Date.now()
    if (remaining <= 0) {
      return 'retryable'
    }
    const worker = await withTimeout(service.eventDelivery.ensureWorker(plugin), remaining, null)
    if (!current()) {
      return 'stopped'
    }
    const left = deadline - Date.now()
    const turnScope = currentScope()
    if (!worker || left <= 0 || !turnScope || typeof worker.memoryTurn !== 'function') {
      return 'retryable'
    }
    try {
      const result = await worker.memoryTurn('afterTurn', botId, text, left, turnScope)
      return result.status === 'handled' ? 'retained' : 'retryable'
    } catch (error) {
      if (!current()) {
        return 'stopped'
      }
      if (retryableRetainError(error)) {
        return 'retryable'
      }
      console.warn('[bots] bot memory retain failed:', error)
      return 'failed'
    }
  }
  return {
    current,
    recall,
    retain,
    textOf: scope.chatVisibility === 'private-home' ? privateMemoryText : chatMemoryText
  }
}

type Binding = NonNullable<ReturnType<typeof bindProvider>>

function safeScope(
  chatScopeOf: BotMemoryChatScopeLookup,
  botId: string,
  sessionId: string
): BotMemoryChatScope {
  try {
    return chatScopeOf(botId, sessionId)
  } catch {
    return unknownBotMemoryChatScope()
  }
}

export function withBotPluginMemory(
  context: BotTurnContext,
  botById: BotLookup,
  chatScopeOf: BotMemoryChatScopeLookup = () => unknownBotMemoryChatScope()
): BotTurnContext {
  const retainer = createMemoryRetainer()
  const finishTurn = (
    sessionId: string,
    turnId: string,
    readItems: ReadItems,
    ended?: TurnEndedVerdict
  ) => {
    if (ended?.outcome === 'success') {
      retainer.schedule(sessionId, turnId, readItems)
    } else {
      retainer.drop(sessionId, turnId, readItems)
    }
  }
  return {
    ...context,
    async dispose() {
      try {
        await retainer.dispose()
      } finally {
        await context.dispose?.()
      }
    },
    handedOver(sessionId, message) {
      void retainer.wait(sessionId)
      context.handedOver?.(sessionId, message)
    },
    async plan(sessionId, message, held, clientMessageId) {
      const pending = context.plan(sessionId, message, held, clientMessageId)
      const botId = context.botIdForSession(sessionId)
      if (!botId || !clientMessageId) {
        return pending
      }
      const binding = bindProvider(botId, sessionId, botById, context, chatScopeOf)
      const text = binding && binding.textOf(message)
      if (!binding || !text) {
        return pending
      }
      const deadline = Date.now() + RECALL_TIMEOUT_MS
      await retainer.wait(sessionId, Math.max(0, deadline - Date.now()))
      const [plan, note] = await Promise.all([pending, binding.recall(text, deadline)])
      if (!binding.current()) {
        return plan
      }
      retainer.remember(sessionId, agentJournalSubmissionKey(clientMessageId), binding)
      if (typeof note !== 'string' || !note.trim()) {
        return plan
      }
      const recalled = untrustedContent('Recalled bot memory', sliceAtCodeUnitLimit(note, 4000))
      return {
        ...(plan ?? { given: () => {} }),
        // The sender can still be preparing history when the owner disconnects the provider.
        get text() {
          const base = plan?.text ?? ''
          return binding.current() ? [base, recalled].filter(Boolean).join('\n\n') : base
        }
      }
    },
    turnEnded(sessionId, turnId, readItems, writeNote, ended, recordKeys) {
      context.turnEnded?.(sessionId, turnId, readItems, writeNote, ended, recordKeys)
      finishTurn(sessionId, turnId, readItems, ended)
    },
    turnReplied(sessionId, turnId, readItems, ended) {
      context.turnReplied?.(sessionId, turnId, readItems, ended)
      finishTurn(sessionId, turnId, readItems, ended)
    }
  }
}

export type { Binding }
