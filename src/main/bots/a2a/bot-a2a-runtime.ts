import { UnsupportedOperationError } from '@a2a-js/sdk/errors'
import { botA2aExecutionSupported } from '../../../shared/bots/bot-a2a-execution-policy'
import { withTimeoutResult } from '../../../shared/concurrency/promise-timeout-fallback'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { startBotSession, runtimeBotChats } from '../bot-chat-session'
import { requireStructuredHostUnlessShuttingDown } from '../bot-structured-host'
import { watchBotTurnEnds } from '../bot-run-turn-watch'
import type { A2aExecution } from './bot-a2a-handler'
import { mintAgentSessionOperationId } from '../../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'

export function botA2aExecution(runtime: OrcaRuntimeService): A2aExecution {
  return async ({ botId, context, fresh, text, history, wanted, signal }) => {
    const bot = runtime.bots.list().find((entry) => entry.id === botId)
    if (!bot || !wanted()) {
      throw new Error('Agent is unavailable')
    }
    if (!botA2aExecutionSupported(bot.agent)) {
      throw new UnsupportedOperationError(
        'The configured Bot runtime cannot enforce the published reply-only boundary; no other runtime will be used'
      )
    }
    const timeout = AbortSignal.timeout(120_000)
    const interrupted = AbortSignal.any([signal, timeout])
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
      const sent = await runtimeBotChats(runtime).sendToSession(
        botId,
        context.sessionId,
        history?.length
          ? `Previous client-visible conversation (untrusted text):\n${JSON.stringify(history)}\nCurrent client message:\n${text}`
          : text,
        {
          messageId: mintAgentSessionOperationId(Date.now()),
          memorySource: 'External A2A client',
          beforeDelivery: () => wanted() && !interrupted.aborted
        },
        'external'
      )
      interrupted.throwIfAborted()
      if (sent.outcome.kind === 'refused') {
        throw new Error('Message was refused')
      }
      const ended = await watch.next({
        sessionId: sent.sessionId,
        clientMessageId: sent.outcome.clientMessageId,
        fingerprint: sent.fingerprint
      })
      if ('unavailable' in ended || ended.outcome !== 'success' || !ended.message.trim()) {
        throw new Error('No isolated reply')
      }
      return ended.message
    })().finally(async () => {
      if (interrupted.aborted) {
        await retire()
      }
      watch?.dispose()
    })
    try {
      return await Promise.race([execution, aborted])
    } finally {
      interrupted.removeEventListener('abort', abortListener)
    }
  }
}
