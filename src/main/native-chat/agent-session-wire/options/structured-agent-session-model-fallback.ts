import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  activeChatModelFallback,
  chatSendModel,
  modelUsageWindow
} from '../../../../shared/agent-session/options/model-fallback/chat-model-fallback'
import { modelReturnNotice } from '../../../../shared/agent-session/options/model-fallback/chat-model-fallback-notice'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_TURN_NOTICE_PRESENTATION } from '../../../../shared/agent-session/journal/agent-session-turn-notice'
import { subscriptionSpentUntil } from '../../../../shared/agent-accounts/next-account-in-order'
import { STALE_THRESHOLD_MS } from '../../../rate-limits/service/service-types'
import type { StructuredAgentSessionHostDeps } from '../host/structured-agent-session-host-types'
import type { AgentSessionTurnContext } from '../operations/structured-agent-session-turns'

type Deps = Pick<StructuredAgentSessionHostDeps, 'usageLimitAutoContinue' | 'launchAccountHome'> & {
  store: Pick<StructuredAgentSessionHostDeps['store'], 'updateRecord'>
}

const accountMoved = new Error('account moved')

/** The model this send runs on while the chat's fallback is in force. The fallback ends here, at
 *  the next send, once a fresh reading of the account the chat launches on shows room for the
 *  chat's own model. Anything short of that keeps the fallback. */
export async function structuredSendFallbackModel(
  deps: Deps,
  ctx: Pick<AgentSessionTurnContext, 'journal' | 'fence' | 'logger'>,
  record: AgentSessionRecord | null | undefined,
  sendModel: string | undefined,
  now: () => number
): Promise<string | undefined> {
  const fallback = record && activeChatModelFallback(record)
  if (!fallback) {
    return undefined
  }
  const model = chatSendModel(record, sendModel)
  const window = modelUsageWindow(record.provider, fallback.from)
  if (!model || !window) {
    return model
  }
  const auto = deps.usageLimitAutoContinue
  const witness = () => auto?.accountWitness?.(record.provider)
  const read = witness()
  try {
    const home = await deps.launchAccountHome?.(record, 'identity')
    const usage = home ? await auto?.accountUsage?.(record.provider, home) : undefined
    const reading = usage?.account?.read()
    const at = now()
    const hasRoom =
      reading?.status === 'ok' &&
      at - reading.updatedAt <= STALE_THRESHOLD_MS &&
      // A reading from before the fallback was saved describes the account the chat has left.
      reading.updatedAt >= fallback.at &&
      Boolean(reading[window]) &&
      subscriptionSpentUntil(reading, window, at) === undefined
    if (!hasRoom) {
      return model
    }
    const ended = await deps.store.updateRecord(
      record.sessionId,
      { kind: 'model-fallback-end', fallback, now: at },
      // Runs in the store's queue, so an account move up to the write keeps the fallback.
      () => {
        if (witness() !== read) {
          throw accountMoved
        }
      }
    )
    if (!ended) {
      return model
    }
  } catch (error) {
    if (error !== accountMoved) {
      ctx.logger.warn('ending the model fallback failed', {
        scope: 'chat-model-return',
        sessionId: record.sessionId,
        error
      })
    }
    return model
  }
  await ctx.journal
    .appendItem(
      { provider: 'orca', clientMessageId: `model-return:${fallback.turnItemId}` },
      {
        kind: 'status',
        text: modelReturnNotice(record.provider, fallback),
        tone: 'notice',
        presentation: AGENT_SESSION_TURN_NOTICE_PRESENTATION
      },
      { fence: ctx.fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    .catch((error: unknown) =>
      ctx.logger.warn('writing the model return note failed', {
        scope: 'chat-model-return-note',
        sessionId: record.sessionId,
        error
      })
    )
  return undefined
}

type SendOptions = Readonly<Record<string, string>> | undefined

/** A send's options and selection with the chat's fallback model in place of the chosen model. */
export async function withStructuredSendFallback(
  deps: Deps,
  ctx: Pick<AgentSessionTurnContext, 'journal' | 'fence' | 'logger'>,
  record: AgentSessionRecord | null | undefined,
  send: { options?: SendOptions; selection?: SendOptions },
  now: () => number
): Promise<{ options: SendOptions; selection: SendOptions }> {
  const chosen = send.selection ?? send.options
  const model = await structuredSendFallbackModel(deps, ctx, record, chosen?.model, now)
  const withFallback = model ? { ...chosen, model } : chosen
  return send.selection
    ? { options: send.options, selection: withFallback }
    : { options: withFallback, selection: undefined }
}
