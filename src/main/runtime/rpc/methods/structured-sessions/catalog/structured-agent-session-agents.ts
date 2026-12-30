// Negotiate registered-agents.v1 for this build's declared agent capabilities; older clients know only Claude/Codex.
// subscribeAvailability separately negotiates complete health snapshots from one shared host resource.

import {
  type AgentSessionAgentsResult,
  AGENT_SESSION_AGENTS_METHOD
} from '../../../../../../shared/agent-session/agent-discovery/agent-session-registered-agents'
import {
  AGENT_SESSION_AVAILABILITY_METHOD,
  type AgentSessionAvailabilityFrame
} from '../../../../../../shared/agent-session/agent-discovery/agent-session-agent-availability'
import { structuredAgentRuntimeMetadataList } from '../../../../agent-session/installation/structured-agent-runtime-metadata'
import { defineMethod, defineStreamingMethod } from '../../../core'
import { requireStructuredCapability } from '../creation/structured-agent-session-gate'
import {
  AgentsParams,
  AvailabilityParams
} from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-params'
import {
  clientReadsProvisionalAvailability,
  clientReadsStructuredSessionAgent
} from '../structured-agent-session-policy'
import { bindStructuredAgentSessionStream } from '../subscriptions/structured-agent-session-status-stream'
import { structuredAgentSessionAvailabilitySubscriptionId } from '../subscriptions/structured-agent-session-subscription-id'

export const STRUCTURED_AGENT_SESSION_AGENTS_METHODS = [
  defineMethod({
    name: AGENT_SESSION_AGENTS_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    // The host's agents and what each can do: the phone's "Fork from this response" reads it.
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: AgentsParams,
    // Read build-time registrations without installing the host, matching createSupport.
    handler: async (_params, ctx): Promise<AgentSessionAgentsResult> => {
      requireStructuredCapability(ctx)
      return {
        agents: structuredAgentRuntimeMetadataList()
          .filter(({ definition }) => clientReadsStructuredSessionAgent(ctx, definition.agent))
          .map(({ definition }) => ({
            agent: definition.agent,
            capabilities: {
              ...definition.capabilities,
              // Orca lists the servers of an agent with no `/mcp` of its own.
              mcpServers: true
            },
            ...(definition.managedRuntime?.() ? { managedRuntime: true as const } : {}),
            ...(definition.displayName ? { displayName: definition.displayName } : {}),
            ...(definition.iconUrl ? { iconUrl: definition.iconUrl } : {}),
            ...(definition.iconUrl && definition.iconMonochrome
              ? { iconMonochrome: true as const }
              : {}),
            ...(definition.permissionModes ? { permissionModes: definition.permissionModes } : {}),
            ...(definition.custom ? { custom: true as const } : {})
          }))
      }
    }
  }),
  defineStreamingMethod({
    name: AGENT_SESSION_AVAILABILITY_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    // Cached chat-program availability on one stream; gated on agent-session.availability.phone.v1.
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: AvailabilityParams,
    handler: async (_params, ctx, emit) => {
      requireStructuredCapability(ctx)
      const subscriptionId = structuredAgentSessionAvailabilitySubscriptionId(ctx)
      let release = (): void => {}
      const stream = bindStructuredAgentSessionStream(ctx, subscriptionId, () => release())
      if (stream.isClosed()) {
        return
      }
      const readsProvisional = clientReadsProvisionalAvailability(ctx)
      release = ctx.runtime.parts.chats.subscribeStructuredAgentAvailability(
        (agents, publication) => {
          // The settled snapshot that ends this pass, or the one superseding it, still reaches them.
          if (publication?.versionsPending && !readsProvisional) {
            return
          }
          const frame: AgentSessionAvailabilityFrame = {
            type: 'availability',
            // Expose only agents the client can open.
            agents: agents.filter(({ agent }) => clientReadsStructuredSessionAgent(ctx, agent)),
            // An early snapshot, sent before every `--version` check finished.
            ...(publication?.versionsPending ? { versionsPending: true as const } : {})
          }
          emit(frame)
        }
      )
      // A replayed snapshot can close the transport before `release` was assigned.
      if (stream.isClosed()) {
        release()
      }
    }
  })
] as const
