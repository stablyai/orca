import {
  CancelUsageLimitContinueParams,
  ResumeUsageLimitContinueParams
} from '../../../../../../shared/rpc-contract/structured-agent-session/usage-limit-continue-params'
import { defineMethod } from '../../../core'
import { requireInstalledStructuredHost } from '../creation/structured-agent-session-gate'

export const STRUCTURED_AGENT_SESSION_USAGE_LIMIT_CONTINUE_METHODS = [
  defineMethod({
    name: 'agentSession.cancelUsageLimitContinue',
    permission: 'workspace',
    share: 'not-shared',
    params: CancelUsageLimitContinueParams,
    handler: async (params, ctx) => {
      const host = await requireInstalledStructuredHost(ctx, params.sessionId)
      await host.usageLimitContinue.cancel(params)
      return { ok: true as const }
    }
  }),
  // The clock on a stopped cut the person cancelled: withdraw that cancel so the host schedules it.
  defineMethod({
    name: 'agentSession.resumeUsageLimitContinue',
    permission: 'workspace',
    share: 'not-shared',
    params: ResumeUsageLimitContinueParams,
    handler: async (params, ctx) => {
      const host = await requireInstalledStructuredHost(ctx, params.sessionId)
      await host.usageLimitContinue.resume(params)
      return { ok: true as const }
    }
  })
]
