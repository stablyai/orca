import { CancelUsageLimitContinueParams } from '#shared/rpc-contract/structured-agent-session/usage-limit-continue-params'
import { defineMethod } from '../../../core'
import { requireInstalledStructuredHost } from '../creation/structured-agent-session-gate'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

export const STRUCTURED_AGENT_SESSION_USAGE_LIMIT_CONTINUE_METHODS = [
  defineMethod({
    name: 'agentSession.cancelUsageLimitContinue',
    permission: 'workspace',
    share: 'not-shared',
    // "Don't continue" on a usage-limit row the host manages at its reset.
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: CancelUsageLimitContinueParams,
    handler: async (
      params,
      ctx
    ): Promise<RpcResultByMethod['agentSession.cancelUsageLimitContinue']> => {
      const host = await requireInstalledStructuredHost(ctx, params.sessionId)
      await host.usageLimitContinue.cancel(params)
      return { ok: true as const }
    }
  }),
  defineMethod({
    name: 'agentSession.resumeUsageLimitContinue',
    permission: 'workspace',
    share: 'not-shared',
    // "Auto-continue on reset" on that same row.
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: CancelUsageLimitContinueParams,
    handler: async (
      params,
      ctx
    ): Promise<RpcResultByMethod['agentSession.resumeUsageLimitContinue']> => {
      const host = await requireInstalledStructuredHost(ctx, params.sessionId)
      await host.usageLimitContinue.resume(params)
      return { ok: true as const }
    }
  })
]
