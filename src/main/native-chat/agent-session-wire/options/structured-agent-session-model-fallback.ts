import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  activeChatModelFallback,
  chatSendModel,
  modelUsageWindow
} from '../../../../shared/agent-session/options/model-fallback/chat-model-fallback'
import { modelReturnNotice } from '../../../../shared/agent-session/options/model-fallback/chat-model-fallback-notice'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_TURN_NOTICE_PRESENTATION } from '../../../../shared/agent-session/journal/agent-session-turn-notice'
import { hasVerifiedAccountRoom } from '../../../../shared/agent-accounts/account-tier-burn'
import type { StructuredAgentSessionHostDeps } from '../host/structured-agent-session-host-types'
import type { AgentSessionTurnContext } from '../operations/structured-agent-session-turns'

type Deps = Pick<StructuredAgentSessionHostDeps, 'usageLimitAutoContinue' | 'launchAccountHome'> & {
  store: Pick<StructuredAgentSessionHostDeps['store'], 'updateRecord'>
}

/** The model this send runs on while the chat's fallback is in force. The fallback ends here, at
 *  the next send, once the account the chat launches on reads room for the chat's own model. */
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
  const home = await deps.launchAccountHome?.(record, 'identity').catch(() => null)
  const usage = home
    ? await deps.usageLimitAutoContinue
        ?.accountUsage?.(record.provider, home)
        .catch(() => undefined)
    : undefined
  const at = now()
  if (!hasVerifiedAccountRoom(usage?.account?.read(), at, window)) {
    return model
  }
  await deps.store.updateRecord(record.sessionId, {
    kind: 'model-fallback',
    fallback: null,
    now: at
  })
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
