import type { z } from 'zod'
import type { PluginCapabilityKind } from '../../../../shared/plugins/capabilities/plugin-capabilities'
import type { PluginEventName } from '../../../../shared/plugins/manifest/plugin-manifest'
import { workspaceChangedPayloadSchema } from '../../../../shared/plugins/events/plugin-events'
import type {
  pluginActiveAgentSchema,
  pluginWorkspaceContextSchema
} from '../../../../shared/plugins/workers/plugin-host-api-workspace-context'

export type PluginActiveAgent = z.output<typeof pluginActiveAgentSchema>

type Context = z.output<typeof pluginWorkspaceContextSchema>

/**
 * Without `agent:read` a recipient still learns which surface is focused and its ids, but never
 * which agent runs there or the provider's own session id.
 */
export function gatePluginActiveAgent(context: Context, canReadAgent: boolean): Context {
  const activeAgent = context?.activeAgent
  if (!context || !activeAgent || canReadAgent) {
    return context
  }
  return { ...context, activeAgent: { ...activeAgent, providerSessionId: null, agent: null } }
}

export function canReadPluginAgents(granted: readonly PluginCapabilityKind[] | null): boolean {
  return granted?.includes('agent:read') === true
}

/** An event's payload as one recipient may see it; only `workspace.changed` carries an agent. */
export function pluginEventPayloadForRecipient(
  event: PluginEventName,
  payload: unknown,
  granted: readonly PluginCapabilityKind[] | null
): unknown {
  if (event !== 'workspace.changed') {
    return payload
  }
  const changed = workspaceChangedPayloadSchema.safeParse(payload)
  return changed.success
    ? { context: gatePluginActiveAgent(changed.data.context, canReadPluginAgents(granted)) }
    : payload
}
