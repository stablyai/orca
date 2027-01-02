import { SHARE_BY_ENVELOPE_SESSION } from '#shared/bots/sharing/bot-share-rpc-methods'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import { defineMethod, InvalidArgumentError } from '../core'
import { isPersonRpcCaller } from '../callers/rpc-caller-identity'
import { assertBotGroupSessionAccess } from '../../../bots/groups/bot-group-session-access'
import { CancelParams } from '#shared/rpc-contract/structured-agent-session/structured-agent-session-params'
import {
  requireStructuredCleanupHost,
  structuredCallerFor as callerFor
} from './structured-sessions/creation/structured-agent-session-gate'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { MEMBER_SCOPED } from '../callers/rpc-method-callers'

/** Stops a session's turn; a bot group's member session only for a caller in its group. */
export const STRUCTURED_AGENT_SESSION_CANCEL_METHOD = defineMethod({
  name: 'agentSession.cancel',
  permission: 'workspace',
  share: SHARE_BY_ENVELOPE_SESSION,
  callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
  params: CancelParams,
  handler: async (params, ctx): Promise<RpcResultByMethod['agentSession.cancel']> => {
    if (
      params.goalStopRecoveryId &&
      (!isPersonRpcCaller(ctx) || ctx.orchestrationCaller !== undefined)
    ) {
      throw new InvalidArgumentError('Only a person can confirm a stopped goal.')
    }
    assertBotGroupSessionAccess(ctx.runtime, params.envelope.sessionId)
    return requireStructuredCleanupHost(ctx).mutations.cancel(callerFor(ctx), params, {
      // A group room shows no task strip, so nothing there could stop a spared task.
      sparesListedTasks: !isBotGroupMemberSession(params.envelope.sessionId)
    })
  }
})
