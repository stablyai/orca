import { hostWorktreeTarget } from '#shared/worktree/host-qualified-identity'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { AGENT_SESSION_WRITE_NOTICE_COPY } from '#shared/agent-session/failures/agent-session-write-notice-copy'
import { agentCopyForAgent } from '#shared/agent-launch/catalog/agent-copy-id'
import { findAgentCopy } from '#shared/agent-launch/catalog/agent-copies'
import { agentSessionRefusalError } from '#shared/agent-session/failures/agent-session-wire-refusals'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { AgentSessionAttachParams } from '../../../../../native-chat/agent-session-wire/acquisition/structured-agent-session-attach'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { StructuredAgentSessionCreateOptions } from '../../../../../native-chat/agent-session-wire/acquisition/structured-agent-session-create'
import type { StructuredAgentId } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'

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

// Phones and Session History send just the conversation, even after the terminal has closed.
export async function withTerminalConversationCopy<
  T extends {
    agent: string
    worktree: string
    agentCopy?: string
    resumeFrom?: { providerSessionId: string }
  }
>(runtime: OrcaRuntimeService, request: T): Promise<T> {
  if (!request.resumeFrom) {
    return request
  }
  if (request.agentCopy) {
    if (!agentCopyForAgent(request.agentCopy, request.agent)) {
      throw agentSessionRefusalError('agent_session_operation_invalid', {
        reason: 'requestMalformed'
      })
    }
    return request
  }
  const copies = runtime.parts.host.requireStore().parts.terminalConversationCopies
  const workspace = request.worktree.replace(/^id:/, '')
  const target = hostWorktreeTarget({ id: workspace, hostId: LOCAL_EXECUTION_HOST_ID })
  // The OpenCode versions share History rows, but a copy belongs to one version.
  const agentCopy = agentCopyForAgent(
    copies?.get(target, request.agent, request.resumeFrom.providerSessionId),
    request.agent
  )
  if (!agentCopy) {
    return request
  }
  // Only a local hook can record a copy. A remote twin may have the same workspace ID.
  const location = await runtime.parts.chatHost.structuredSessionLocations.resolve(request.worktree)
  return location.executionHostId === target.hostId && location.workspaceId === target.id
    ? { ...request, agentCopy }
    : request
}

export function missingAgentCopyError(id: string, resuming: boolean): Error {
  return resuming
    ? agentSessionRefusalError(
        'agent_session_identity_required',
        { reason: 'agentCopyMissing' },
        AGENT_SESSION_WRITE_NOTICE_COPY.agentCopyMissing
      )
    : new Error(`Unknown agent copy "${id}"`)
}

/**
 * The named agent copy the chat runs as; one this host lacks refuses before anything exists. A fork
 * runs as its source's copy, so one that names another is malformed, refused before the source is copied.
 */
export function refuseAgentCopy(
  runtime: Pick<OrcaRuntimeService['parts']['host'], 'requireStore'>,
  host: Pick<StructuredAgentSessionHost, 'deps'> | null,
  args: {
    agent: string
    agentCopy?: string
    forkFrom?: { sessionId: string }
    resumeFrom?: { providerSessionId: string }
    envelope: { sessionId: string }
  }
): void {
  const { agentCopy, forkFrom } = args
  const source = forkFrom ? host?.deps.store.getRecord(forkFrom.sessionId) : null
  if (source && agentCopy && source.agentCopy !== agentCopy) {
    throw agentSessionRefusalError('agent_session_operation_invalid', {
      reason: 'requestMalformed'
    })
  }
  const id = agentCopy ?? agentCopyForAgent(source?.agentCopy, args.agent)
  if (!id) {
    return
  }
  const copy = findAgentCopy(runtime.requireStore().getSettings(), id)
  if (copy?.agent !== args.agent) {
    throw missingAgentCopyError(id, !!args.resumeFrom)
  }
  if (
    copy.disabled &&
    !args.resumeFrom &&
    host?.deps.store.getRecord(args.envelope.sessionId)?.agentCopy !== id
  ) {
    throw agentSessionRefusalError('agent_session_operation_invalid', {
      reason: 'agentCopyDisabled'
    })
  }
}
