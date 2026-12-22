import { defineMethod } from '../../../core'
import { TurnDiffBoundsParams } from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-params'
import {
  ensureStructuredHostInstalled,
  requireStructuredCapability,
  requireStructuredSessionHost
} from '../creation/structured-agent-session-gate'

export const STRUCTURED_AGENT_SESSION_TURN_DIFF_BOUNDS_METHOD = defineMethod({
  name: 'agentSession.turnDiffBounds',
  permission: 'workspace',
  share: 'not-shared',
  params: TurnDiffBoundsParams,
  handler: async (params, ctx) => {
    requireStructuredCapability(ctx)
    await ensureStructuredHostInstalled(ctx)
    return requireStructuredSessionHost(ctx, params.sessionId).rewindCheckpoints.turnDiffBounds(
      params.sessionId,
      params.itemId,
      ctx.signal,
      params.filePath
    )
  }
})
