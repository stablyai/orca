import type { RpcContext } from '../../core'
import {
  AgentLaunchStructuredSessionRefusedError,
  type AgentLaunchStructuredSurface
} from '../../../../agent-launch/agent-launch-surface-factories'
import { AgentLaunchSessionAlreadyExistsError } from '#shared/agent-launch/contracts/agent-launch-session-already-exists'
import { isAgentSessionCreateAdmissionRefusal } from '#shared/agent-session/failures/agent-session-definitive-refusal'
import type { AgentSessionWireRefusal } from '#shared/agent-session/failures/agent-session-wire-refusals'
import type { StructuredAgentId } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { openReleasedHolder } from './agent-launch-resume-holder'

type CreateRefusal = { beforeCommit?: true; refusal: AgentSessionWireRefusal }

/** A refused create opens the released chat that already holds the conversation, or throws. */
export async function answerRefusedCreate(
  context: RpcContext,
  created: CreateRefusal,
  launch: {
    callerNamedSession: boolean
    resumeFrom?: { providerSessionId: string }
    /** The launch names a model or other options, which reopening the holding chat would drop. */
    picksOptions: boolean
    worktreeId: string
    agent: StructuredAgentId
    activate: boolean
  }
): Promise<AgentLaunchStructuredSurface> {
  const { refusal } = created
  const beforeCommit = createRefusedBeforeCommit(created)
  const holder =
    launch.resumeFrom && !launch.picksOptions
      ? await openReleasedHolder(context, refusal, {
          beforeCommit,
          worktreeId: launch.worktreeId,
          agent: launch.agent,
          providerSessionId: launch.resumeFrom.providerSessionId,
          activate: launch.activate
        })
      : null
  if (holder) {
    return holder
  }
  // A caller-named session conflict must surface to that caller, never downgrade to terminal.
  if (launch.callerNamedSession && refusal.code === 'agent_session_conflict') {
    throw new AgentLaunchSessionAlreadyExistsError()
  }
  throw new AgentLaunchStructuredSessionRefusedError(
    refusal.code,
    refusal.message,
    beforeCommit,
    refusal.details
  )
}

/** The create proved it changed nothing: refused before commit, or an attach admission refusal
 *  that carries the attempt proof (the renderer trusts the same proof). */
function createRefusedBeforeCommit(created: CreateRefusal): boolean {
  return (
    created.beforeCommit === true ||
    (created.refusal.createAttemptRefusedBeforeCommit === true &&
      isAgentSessionCreateAdmissionRefusal(created.refusal))
  )
}
