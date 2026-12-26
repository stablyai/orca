import type { RpcContext } from '../../core'
import {
  AgentLaunchStructuredSessionRefusedError,
  type AgentLaunchStructuredSurface
} from '../../../../agent-launch/agent-launch-surface-factories'
import type { AgentSessionWireRefusal } from '#shared/agent-session/failures/agent-session-wire-refusals'
import type { StructuredAgentId } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { structuredAgentSessionTabId } from '#shared/agent-session/view/structured-agent-session-projection'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { callerTabPerson } from '../../../../bots/team-share/teammate-rules'
import { agentSessionOwnerObservationIsLive } from '#shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import { structuredAgentRuntimeMetadata } from '../../../agent-session/installation/structured-agent-runtime-metadata'

/** A resume whose conversation a chat without a live owner holds opens that chat, so one chat
 *  holds each conversation. A live owner, another workspace or another agent keeps the refusal. */
export async function openReleasedHolder(
  context: RpcContext,
  refusal: AgentSessionWireRefusal,
  launch: {
    /** The create proved it changed nothing. */
    beforeCommit: boolean
    worktreeId: string
    agent: StructuredAgentId
    providerSessionId: string
    activate: boolean
  }
): Promise<AgentLaunchStructuredSurface | null> {
  const owner =
    refusal.code === 'agent_session_ownership_unknown' &&
    refusal.details?.reason === 'conversationHeldElsewhere'
      ? refusal.details.owner
      : undefined
  const host = getStructuredAgentSessionHost()
  if (
    !owner ||
    !host ||
    !launch.beforeCommit ||
    owner.workspaceId !== launch.worktreeId ||
    host.sessionAgent(owner.sessionId) !== launch.agent ||
    !stillReleasedHolder(host.deps.store.getRecord(owner.sessionId), launch.providerSessionId)
  ) {
    return null
  }
  const revealed = await host.revealSession(owner.sessionId)
  if (revealed.openRefusal) {
    // The holding chat cannot be read, so a tab for it would not be the resume.
    const { code, message, details } = revealed.openRefusal
    throw new AgentLaunchStructuredSessionRefusedError(code, message, true, details)
  }
  if (!stillReleasedHolder(host.deps.store.getRecord(owner.sessionId), launch.providerSessionId)) {
    return null
  }
  await context.runtime.publishStructuredAgentSessionTab({
    person: callerTabPerson(context.callerScope),
    workspaceId: revealed.workspaceId,
    sessionId: revealed.sessionId,
    agent: revealed.agent,
    activate: launch.activate
  })
  return {
    sessionId: revealed.sessionId,
    handle: structuredAgentSessionTabId(revealed.sessionId),
    fence: host.deps.store.getRecord(revealed.sessionId)?.lease.runtimeFence ?? 0
  }
}

/** Re-read after each await: a `/clear` starts a new conversation, and another client may have
 *  attached the chat since the refusal. */
function stillReleasedHolder(
  record: AgentSessionRecord | null,
  providerSessionId: string
): boolean {
  const head = record?.providerHandleChain.at(-1)
  const history = record && structuredAgentRuntimeMetadata(record.provider)?.sessionHistory
  return (
    !!record &&
    !!head &&
    history?.rowSessionId(head) === providerSessionId &&
    !agentSessionOwnerObservationIsLive(record.lease)
  )
}
