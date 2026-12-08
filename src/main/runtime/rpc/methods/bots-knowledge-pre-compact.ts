import { KnowledgePreCompactParams } from '../../../../shared/rpc-contract/knowledge-params'
import { defineMethod, InvalidArgumentError } from '../core'
import { isAgentRpcCaller } from '../callers/rpc-caller-identity'
import { sessionCallerOf } from '../../orchestration/addressing/orchestration-caller-identity'
import { readActingSessionRecord } from '../orchestration/callers/orchestration-session-caller'
import { requireStructuredHost } from '../../../bots/bot-structured-host'

export const BOT_KNOWLEDGE_PRE_COMPACT_METHOD = defineMethod({
  name: 'bots.knowledge.preCompact',
  permission: 'workspace',
  share: 'not-shared',
  params: KnowledgePreCompactParams,
  handler: async (_params, context) => {
    const caller = sessionCallerOf(context.orchestrationCaller)
    if (
      !isAgentRpcCaller(context.caller) ||
      !caller ||
      context.plugin ||
      context.callerScope?.kind === 'bot-share' ||
      context.pairedDeviceId !== undefined
    ) {
      throw new InvalidArgumentError(
        'Preservation hooks require their actual native provider session'
      )
    }
    await readActingSessionRecord(context.runtime, caller.sessionId, 'bots.knowledge.preCompact')
    const host = await requireStructuredHost(context.runtime)
    const record = host.deps.store.getConversation(caller.sessionId)
    if (!record || record.provider !== 'codex' || !host.deps.adapter.memoryFlush) {
      throw new InvalidArgumentError('The provider has no owned preservation hook')
    }
    await host.deps.adapter.memoryFlush({
      sessionId: caller.sessionId,
      fence: record.currentFence,
      signal: context.signal
    })
    return { ok: true }
  }
})
