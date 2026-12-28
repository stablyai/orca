import { defineLayoutWriteMethod } from '../../../layout-write-method'
import { SetDoneParams } from '#shared/rpc-contract/structured-agent-session/structured-agent-session-params'
import { ownerOnly } from '../../bots/access/caller-gates'
import {
  requireInstalledStructuredHost,
  requireStructuredCapability
} from '../creation/structured-agent-session-gate'

export const STRUCTURED_AGENT_SESSION_SET_DONE_METHOD = defineLayoutWriteMethod({
  // Marks a chat Done or not. Its tab is untouched; the client closes that separately.
  name: 'agentSession.setDone',
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'refused', teammate: 'refused' },
  params: SetDoneParams,
  handler: async (params, ctx) => {
    requireStructuredCapability(ctx)
    ownerOnly(ctx, 'Only the owner moves chats to Done, in Orca.')
    const { tabs } = await requireInstalledStructuredHost(ctx)
    return { done: await tabs.setSessionDone(params.sessionId, params.done) }
  }
})
