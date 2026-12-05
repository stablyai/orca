import type { RpcContext } from '../../core'
import type { AgentLaunchStructuredSurface } from '../../../../agent-launch/agent-launch-surface-factories'
import type { AgentSessionWireRefusal } from '../../../../../shared/agent-session/failures/agent-session-wire-refusals'
import type { StructuredAgentId } from '../../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { AgentSessionRecord } from '../../../../../shared/agent-session/lifecycle/agent-session-record'
import { structuredAgentSessionTabId } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { callerTabPerson } from '../../../../bots/team-share/teammate-rules'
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
    !continuesConversation(host.deps.store.getRecord(owner.sessionId), launch.providerSessionId)
  ) {
    return null
  }
  const revealed = await host.revealSession(owner.sessionId)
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

/** The chat still continues that conversation: a `/clear` since the refusal starts a new one. */
function continuesConversation(
  record: AgentSessionRecord | null,
  providerSessionId: string
): boolean {
  const head = record?.providerHandleChain.at(-1)
  const history = record && structuredAgentRuntimeMetadata(record.provider)?.sessionHistory
  return !!head && history?.rowSessionId(head) === providerSessionId
}
