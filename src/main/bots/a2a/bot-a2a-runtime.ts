import { UnsupportedOperationError } from '@a2a-js/sdk/errors'
import { botA2aExecutionSupported } from '#shared/bots/bot-a2a-execution-policy'
import { withTimeoutResult } from '#shared/concurrency/promise-timeout-fallback'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { startBotSession, runtimeBotChats } from '../chats/bot-chat-session'
import { requireStructuredHostUnlessShuttingDown } from '../hosts/bot-structured-host'
import { watchBotTurnEnds } from '../runs/bot-run-turn-watch'
import { BotA2aExecutionRefusal, type A2aExecution } from './bot-a2a-handler'
import { mintAgentSessionOperationId } from '../../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import { bindBotA2aSession, matchesBotA2aAudience } from './bot-a2a-session-authority'

export function botA2aExecution(runtime: OrcaRuntimeService): A2aExecution {
  return async ({ botId, context, fresh, text, history, wanted, signal: interrupted }) => {
    const bot = runtime.parts.bots.records.list().find((entry) => entry.id === botId)
    if (!bot || !wanted()) {
      throw new Error('Agent is unavailable')
    }
    if (!botA2aExecutionSupported(bot.agent)) {
      throw new UnsupportedOperationError(
        'The configured Bot runtime cannot enforce the published reply-only boundary; no other runtime will be used'
      )
    }
    const matchesAudience = () =>
      matchesBotA2aAudience(
        runtime.parts.orchestration
          .getExistingOrchestrationDbForReceipts()
          ?.botConversationActsFor.getBotConversationActsFor(context.sessionId),
        context.clientId
      )
    const requireAudience = () => {
      if (!matchesAudience()) {
        throw new BotA2aExecutionRefusal()
      }
    }
    if (!fresh) {
      requireAudience()
    }
    const stillWanted = () => wanted() && !interrupted.aborted
    const unbind = bindBotA2aSession(runtime, { botId, context, wanted: stillWanted })
    let host: Awaited<ReturnType<typeof requireStructuredHostUnlessShuttingDown>> | undefined
    let watch: ReturnType<typeof watchBotTurnEnds> | undefined
    let closing: Promise<void> | undefined
    const retire = (): Promise<void> => {
      if (!host) {
        return Promise.resolve()
      }
      closing ??= withTimeoutResult(host.close(context.sessionId, 'user-close'), 5_000)
        .then((result) => {
          if (!result.ok) {
            host?.deps.logger.warn(
              'A2A interrupted session close is unconfirmed; its context will use a new session',
              { scope: 'bot-a2a', sessionId: context.sessionId }
            )
          }
        })
        .finally(() => {
          closing = undefined
        })
      return closing
    }
    let abortListener: () => void = () => {}
    const aborted = new Promise<never>((_resolve, reject) => {
      abortListener = () => {
        watch?.dispose()
        void retire()
        reject(new Error('Execution interrupted'))
      }
      if (interrupted.aborted) {
        abortListener()
      } else {
        interrupted.addEventListener('abort', abortListener, { once: true })
      }
    })
    const execution = (async () => {
      host = await requireStructuredHostUnlessShuttingDown(runtime)
      interrupted.throwIfAborted()
      watch = watchBotTurnEnds(host)
      if (!wanted()) {
        throw new Error('Access was revoked')
      }
      if (fresh) {
        await startBotSession(runtime, bot, {
          sessionId: context.sessionId,
          background: true,
          refuseDuringShutdown: true,
          actsFor: { actsFor: [{ kind: 'external', source: 'a2a', clientId: context.clientId }] }
        })
      }
      interrupted.throwIfAborted()
      requireAudience()
      const sent = await runtimeBotChats(runtime).sendToSession(
        botId,
        context.sessionId,
        history?.length
          ? `Previous client-visible conversation (untrusted text):\n${JSON.stringify(history)}\nCurrent client message:\n${text}`
          : text,
        {
          messageId: mintAgentSessionOperationId(Date.now()),
          memorySource: 'External A2A client',
          beforeDelivery: () => stillWanted() && matchesAudience()
        },
        'external'
      )
      interrupted.throwIfAborted()
      if (sent.outcome.kind === 'refused') {
        throw new BotA2aExecutionRefusal(sent.outcome.refusal.details?.reason)
      }
      if (sent.outcome.kind === 'sent' && sent.outcome.submission?.dispatchState === 'rejected') {
        throw new BotA2aExecutionRefusal(sent.outcome.submission.rejection?.kind)
      }
      const ended = await watch.next({
        sessionId: sent.sessionId,
        clientMessageId: sent.outcome.clientMessageId,
        fingerprint: sent.fingerprint
      })
      if ('refused' in ended && ended.refused) {
        throw new BotA2aExecutionRefusal(ended.refusal?.kind)
      }
      if ('unavailable' in ended || ended.outcome !== 'success' || !ended.message.trim()) {
        throw new Error('No isolated reply')
      }
      return ended.message
    })().finally(async () => {
      if (interrupted.aborted) {
        await retire()
      }
      watch?.dispose()
      unbind()
    })
    try {
      return await Promise.race([execution, aborted])
    } finally {
      interrupted.removeEventListener('abort', abortListener)
    }
  }
}
