import { findAgentCopy } from '../../../../../../shared/agent-launch/catalog/agent-copies'
import { agentSessionRefusalError } from '../../../../../../shared/agent-session/failures/agent-session-wire-refusals'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { AgentSessionAttachParams } from '../../../../../native-chat/agent-session-wire/acquisition/structured-agent-session-attach'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { StructuredAgentSessionCreateOptions } from '../../../../../native-chat/agent-session-wire/acquisition/structured-agent-session-create'
import type { StructuredAgentId } from '../../../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'

export type PreparedStructuredAgentSessionCreate = {
  host: StructuredAgentSessionHost
  attachParams: AgentSessionAttachParams
  hostLaunchDirectory?: string
  catalogModels?: StructuredAgentSessionCreateOptions['catalogModels']
  /** Null when the caller supplied its own location; only a resolved worktree publishes a tab. */
  tab: { workspaceId: string; agent: StructuredAgentId } | null
  /** Absent for older clients and provider-dependent in-process callers. */
  atRest?: StructuredAgentSessionCreateOptions
}

/**
 * The named agent copy the chat runs as; one this host lacks refuses before anything exists. A fork
 * runs as its source's copy, so one that names another is malformed, refused before the source is copied.
 */
export function refuseAgentCopy(
  runtime: Pick<OrcaRuntimeService, 'requireStore'>,
  host: Pick<StructuredAgentSessionHost, 'deps'> | null,
  args: { agent: string; agentCopy?: string; forkFrom?: { sessionId: string } }
): void {
  const { agentCopy, forkFrom } = args
  if (
    agentCopy &&
    findAgentCopy(runtime.requireStore().getSettings(), agentCopy)?.agent !== args.agent
  ) {
    throw new Error(`Unknown agent copy "${agentCopy}"`)
  }
  const source = forkFrom && agentCopy ? host?.deps.store.getRecord(forkFrom.sessionId) : null
  if (source && source.agentCopy !== agentCopy) {
    throw agentSessionRefusalError('agent_session_operation_invalid', {
      reason: 'requestMalformed'
    })
  }
}
