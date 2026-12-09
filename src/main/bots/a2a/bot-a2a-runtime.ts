import { UnsupportedOperationError } from '@a2a-js/sdk/errors'
import { botA2aExecutionSupported } from '../../../shared/bots/bot-a2a-execution-policy'
import { stopChat } from '../../external-conversations/external-conversation-chat'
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
    const host = await requireStructuredHostUnlessShuttingDown(runtime)
    const watch = watchBotTurnEnds(host)
    const timeout = AbortSignal.timeout(120_000)
    const interrupted = AbortSignal.any([signal, timeout])
    let abortListener: (() => void) | undefined
    try {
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
      if (sent.outcome.kind === 'refused') {
        throw new Error('Message was refused')
      }
      const ended = await Promise.race([
        watch.next({
          sessionId: sent.sessionId,
          clientMessageId: sent.outcome.clientMessageId,
          fingerprint: sent.fingerprint
        }),
        new Promise<never>((_resolve, reject) => {
          abortListener = () => {
            void stopChat(host, { sessionId: context.sessionId }).catch(() => undefined)
            reject(new Error('Execution interrupted'))
          }
          if (interrupted.aborted) {
            abortListener()
          } else {
            interrupted.addEventListener('abort', abortListener, { once: true })
          }
        })
      ])
      if ('unavailable' in ended || ended.outcome !== 'success' || !ended.message.trim()) {
        throw new Error('No isolated reply')
      }
      return ended.message
    } finally {
      if (abortListener) {
        interrupted.removeEventListener('abort', abortListener)
      }
      watch.dispose()
    }
  }
}
