import { SubagentAssignmentParams } from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-subagent-assignment-params'
import { defineMethod } from '../../../core'
import { requireInstalledStructuredHost } from '../creation/structured-agent-session-gate'

export const STRUCTURED_AGENT_SESSION_SUBAGENT_ASSIGNMENT_METHODS = [
  defineMethod({
    name: 'agentSession.subagentAssignment',
    share: 'not-shared',
    permission: 'workspace',
    params: SubagentAssignmentParams,
    handler: async (params, ctx) => ({
      prompt: await (
        await requireInstalledStructuredHost(ctx, params.sessionId)
      ).subagentAssignment(params, ctx.signal ?? new AbortController().signal)
    })
  })
]
