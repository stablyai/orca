import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  activeChatModelFallback,
  chatSendModel,
  modelUsageWindow
} from '../../../../shared/agent-session/options/model-fallback/chat-model-fallback'
import { hasVerifiedAccountRoom } from '../../../../shared/agent-accounts/account-tier-burn'
import type { StructuredAgentSessionHostDeps } from '../host/structured-agent-session-host-types'

type Deps = Pick<StructuredAgentSessionHostDeps, 'usageLimitAutoContinue' | 'launchAccountHome'> & {
  store: Pick<StructuredAgentSessionHostDeps['store'], 'updateRecord'>
}

/** The model this send runs on while the chat's fallback is in force. The fallback ends here, at
 *  the next send, once the account the chat launches on reads room for the chat's own model. */
export async function structuredSendFallbackModel(
  deps: Deps,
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
  return undefined
}
