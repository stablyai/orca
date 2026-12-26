// Accept rename retries now; status stream reports the resulting name or failure.

import { defineLayoutWriteMethod } from '../../../layout-write-method'
import { requireInstalledStructuredHost } from '../creation/structured-agent-session-gate'
import { OptionsParams } from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-params'

export const STRUCTURED_AGENT_SESSION_REGENERATE_NAME_METHODS = [
  defineLayoutWriteMethod({
    name: 'agentSession.regenerateName',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: OptionsParams,
    handler: async (params, ctx) => {
      const host = await requireInstalledStructuredHost(ctx, params.sessionId)
      return { accepted: host.mutations.regenerateConversationName(params.sessionId) }
    }
  })
]
