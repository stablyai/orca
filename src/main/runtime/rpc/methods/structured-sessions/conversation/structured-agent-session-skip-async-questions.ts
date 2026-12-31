import { SkipAsyncQuestionsParams } from '#shared/rpc-contract/structured-agent-session/skip-async-questions-params'
import { defineMethod } from '../../../core'
import { requireInstalledStructuredHost } from '../creation/structured-agent-session-gate'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { MEMBER_SCOPED } from '../../../callers/rpc-method-callers'

export const STRUCTURED_AGENT_SESSION_SKIP_ASYNC_QUESTIONS_METHODS = [
  defineMethod({
    name: 'agentSession.skipAsyncQuestions',
    permission: 'workspace',
    share: 'not-shared',
    // Skip on a Codex async question card; phones offer it where the host advertises it.
    callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
    params: SkipAsyncQuestionsParams,
    handler: async (params, ctx): Promise<RpcResultByMethod['agentSession.skipAsyncQuestions']> => {
      const host = await requireInstalledStructuredHost(ctx, params.sessionId)
      await host.mutations.skipAsyncQuestions(params.sessionId, params.itemId)
      return { ok: true as const }
    }
  })
]
