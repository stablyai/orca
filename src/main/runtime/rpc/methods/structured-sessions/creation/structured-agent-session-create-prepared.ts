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

/** The named agent copy the chat runs as; one this host lacks refuses before anything exists. */
export function refuseUnknownAgentCopy(
  runtime: Pick<OrcaRuntimeService, 'requireStore'>,
  agentCopy: string | undefined,
  agent: string
): void {
  if (
    agentCopy &&
    findAgentCopy(runtime.requireStore().getSettings(), agentCopy)?.agent !== agent
  ) {
    throw new Error(`Unknown agent copy "${agentCopy}"`)
  }
}

/** A fork that names a copy other than its source's refuses before the source is copied. */
export function refuseForkAgentCopy(
  host: Pick<StructuredAgentSessionHost, 'deps'> | null,
  forkFrom: { sessionId: string } | undefined,
  requested: string | undefined
): void {
  const source = forkFrom && requested ? host?.deps.store.getRecord(forkFrom.sessionId) : null
  if (source) {
    createAgentCopy(forkFrom, requested, source.agentCopy)
  }
}

/** The copy a create runs as. A fork runs as its source's copy; a request naming another is malformed. */
export function createAgentCopy(
  forkFrom: unknown,
  requested: string | undefined,
  source: string | undefined
): string | undefined {
  if (!forkFrom) {
    return requested
  }
  if (requested && requested !== source) {
    throw agentSessionRefusalError('agent_session_operation_invalid', {
      reason: 'requestMalformed'
    })
  }
  return source
}
