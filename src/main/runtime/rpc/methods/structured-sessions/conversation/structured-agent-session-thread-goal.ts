import { withChatWrite } from '../../../../../bots/migration/migration-state'
// Offer goal controls only when options reports threadGoal; older hosts lack the method.

import { defineMethod } from '../../../core'
import {
  requireStructuredSessionHost as requireSessionHost,
  structuredCallerFor as callerFor
} from '../creation/structured-agent-session-gate'
import { ThreadGoalParams } from '#shared/rpc-contract/structured-agent-session/structured-agent-session-params'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

export const STRUCTURED_AGENT_SESSION_THREAD_GOAL_METHODS = [
  defineMethod({
    name: 'agentSession.threadGoal',
    permission: 'workspace',
    share: 'not-shared',
    // Gated on the phone by agent-session.thread-goal.phone.v1.
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: ThreadGoalParams,
    handler: async (params, ctx): Promise<RpcResultByMethod['agentSession.threadGoal']> =>
      withChatWrite(params.envelope.sessionId, () =>
        requireSessionHost(ctx, params.envelope.sessionId).mutations.changeThreadGoal(
          callerFor(ctx),
          params
        )
      )
  })
]
