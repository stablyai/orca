import { SHARE_BY_ENVELOPE_SESSION } from '../../../../shared/bots/bot-share-rpc-methods'
import { isBotGroupMemberSession } from '../../../../shared/bots/bot-group'
import { defineMethod } from '../core'
import { assertBotGroupSessionAccess } from '../../../bots/bot-group-session-access'
import { CancelParams } from '../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-params'
import {
  requireStructuredCleanupHost,
  structuredCallerFor,
  structuredSendCallerFor
} from './structured-sessions/creation/structured-agent-session-gate'

/** Stops a session's turn; a bot group's member session only for a caller in its group. */
export const STRUCTURED_AGENT_SESSION_CANCEL_METHOD = defineMethod({
  name: 'agentSession.cancel',
  permission: 'workspace',
  share: SHARE_BY_ENVELOPE_SESSION,
  params: CancelParams,
  handler: async (params, ctx) => {
    assertBotGroupSessionAccess(ctx.runtime, params.envelope.sessionId)
    const caller = params.endForSwitch ? structuredSendCallerFor(ctx) : structuredCallerFor(ctx)
    return requireStructuredCleanupHost(ctx).cancel(caller, params, {
      // A group room shows no task strip, so nothing there could stop a spared task.
      sparesListedTasks: !isBotGroupMemberSession(params.envelope.sessionId)
    })
  }
})
