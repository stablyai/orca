import { SHARE_BY_SESSION } from '#shared/bots/sharing/bot-share-rpc-methods'
import { defineMethod, type RpcContext } from '../../../core'
import { requireInstalledStructuredHost } from '../creation/structured-agent-session-gate'
import { CurrentRequestsParams } from '#shared/rpc-contract/structured-agent-session/agent-session-current-requests-params'
import { AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY } from '#shared/agent-session/requests/agent-session-current-requests-capability'
import { agentSessionRefusalError } from '#shared/agent-session/failures/agent-session-wire-refusals'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { MEMBER_SCOPED } from '../../../callers/rpc-method-callers'

export function clientReadsCurrentRequests(
  context: Pick<RpcContext, 'clientKind' | 'clientCapabilities'>
): boolean {
  return (
    context.clientKind === undefined ||
    context.clientCapabilities?.includes(AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY) === true
  )
}

/** A phone that reads current requests gets only the chat agent's own rows, unless its read draws subagents' own transcripts. */
export function phoneAgentSessionReadScope(
  context: Pick<RpcContext, 'clientKind' | 'clientCapabilities'>,
  subagentRows: 1 | undefined
): 'own-agent' | undefined {
  return context.clientKind === 'mobile' &&
    clientReadsCurrentRequests(context) &&
    subagentRows !== 1
    ? 'own-agent'
    : undefined
}

export const STRUCTURED_AGENT_SESSION_CURRENT_REQUESTS_METHODS = [
  defineMethod({
    name: 'agentSession.currentRequests',
    permission: 'workspace',
    share: SHARE_BY_SESSION,
    callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
    params: CurrentRequestsParams,
    handler: async (params, ctx): Promise<RpcResultByMethod['agentSession.currentRequests']> => {
      if (!clientReadsCurrentRequests(ctx)) {
        throw agentSessionRefusalError('structured_agent_session_unsupported', {
          reason: 'clientCapabilityMissing'
        })
      }
      return (await requireInstalledStructuredHost(ctx, params.sessionId)).readCurrentRequests(
        params
      )
    }
  })
]
