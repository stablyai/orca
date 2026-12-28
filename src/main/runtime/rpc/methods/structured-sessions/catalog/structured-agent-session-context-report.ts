import type { AgentSessionContextReportResult } from '../../../../../../shared/agent-session/conversation-context/agent-session-context-details'
import { OptionsParams } from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-params'
import { defineMethod } from '../../../core'
import { requireInstalledStructuredHost } from '../creation/structured-agent-session-gate'

export const STRUCTURED_AGENT_SESSION_CONTEXT_REPORT_METHODS = [
  defineMethod({
    name: 'agentSession.contextReport',
    permission: 'workspace',
    share: 'not-shared',
    params: OptionsParams,
    // Asks the running agent directly, outside the conversation's mutation queue.
    handler: async ({ sessionId }, ctx): Promise<AgentSessionContextReportResult> => {
      const host = await requireInstalledStructuredHost(ctx, sessionId)
      const provider = host.deps.store.getRecord(sessionId)?.provider
      const read = provider && host.deps.agents.registration(provider)?.adapter.readContextReport
      return read ? await read(sessionId) : { status: 'unsupported' }
    }
  })
]
