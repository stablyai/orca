import { defineLayoutWriteMethod } from '../../../layout-write-method'
import { OptionsParams } from '#shared/rpc-contract/structured-agent-session/structured-agent-session-params'
import { ownerOnly } from '../../bots/access/caller-gates'
import {
  requireInstalledStructuredHost,
  requireStructuredCapability
} from '../creation/structured-agent-session-gate'

export const STRUCTURED_AGENT_SESSION_REMOVE_CLOSED_METHOD = defineLayoutWriteMethod({
  // Takes a closed chat off its workspace's list; the chat, its history and its name stay.
  name: 'agentSession.removeClosedFromList',
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'refused', teammate: 'refused' },
  params: OptionsParams,
  handler: async (params, ctx) => {
    requireStructuredCapability(ctx)
    ownerOnly(ctx, 'Only the owner removes closed chats, in Orca.')
    const { store } = (await requireInstalledStructuredHost(ctx)).deps
    // An open chat is not on the closed list.
    if (
      !store.isSessionTabVisible(params.sessionId) &&
      !store.isSessionInBackground(params.sessionId)
    ) {
      await store.clearUserClosedMarks([params.sessionId])
    }
    return { ok: true as const }
  }
})
