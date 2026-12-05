import { SHARE_BY_SESSION } from '../../../../../../shared/bots/bot-share-rpc-methods'
import {
  ReadCardStatesParams,
  WriteCardStateParams,
  type AgentSessionReadCardStatesResult,
  type AgentSessionWriteCardStateResult
} from '../../../../../../shared/rpc-contract/structured-agent-session/agent-session-card-state-params'
import { defineMethod } from '../../../core'
import { requireInstalledStructuredHost } from '../creation/structured-agent-session-gate'

export const STRUCTURED_AGENT_SESSION_CARD_STATE_METHODS = [
  defineMethod({
    name: 'agentSession.readCardStates',
    permission: 'workspace',
    share: SHARE_BY_SESSION,
    params: ReadCardStatesParams,
    handler: async (params, ctx): Promise<AgentSessionReadCardStatesResult> => {
      const host = await requireInstalledStructuredHost(ctx, params.sessionId, true)
      if (!host.deps.store.getConversation(params.sessionId)) {
        return { ok: false, error: 'session_not_found' }
      }
      const rows = await host.deps.store.cardStates().read(params.sessionId, params.surfaceIds)
      return {
        ok: true,
        states: rows.map(({ surfaceId, base, atItemId, patches }) => ({
          surfaceId,
          base,
          atItemId,
          patches
        }))
      }
    }
  }),
  defineMethod({
    name: 'agentSession.writeCardState',
    permission: 'workspace',
    share: SHARE_BY_SESSION,
    params: WriteCardStateParams,
    handler: async (params, ctx): Promise<AgentSessionWriteCardStateResult> => {
      const host = await requireInstalledStructuredHost(ctx, params.sessionId)
      if (!host.deps.store.getConversation(params.sessionId)) {
        return { ok: false, error: 'session_not_found' }
      }
      const refused = await host.deps.store.cardStates().write(params)
      return refused === null ? { ok: true, saved: true } : { ok: true, saved: false, refused }
    }
  })
]
