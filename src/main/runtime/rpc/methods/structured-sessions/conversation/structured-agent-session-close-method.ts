import { defineLayoutWriteMethod } from '../../../layout-write-method'
import { callerTabPerson } from '../../../../../bots/team-share/teammate-rules'
import { OptionsParams } from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-params'
import {
  requireStructuredCapability,
  requireStructuredCleanupHost
} from '../creation/structured-agent-session-gate'
import { closeChatTab } from '../../../../agent-session/lifecycle/chat-tab-close'

export const STRUCTURED_AGENT_SESSION_CLOSE_METHOD = defineLayoutWriteMethod({
  // Close only provider/in-memory state, preserving record/journal for future attachment.
  name: 'agentSession.close',
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
  params: OptionsParams,
  handler: async (params, ctx) => {
    requireStructuredCapability(ctx)
    await closeChatTab(ctx.runtime, params.sessionId, () => requireStructuredCleanupHost(ctx), {
      person: callerTabPerson(ctx.callerScope)
    })
    return { ok: true as const }
  }
})
