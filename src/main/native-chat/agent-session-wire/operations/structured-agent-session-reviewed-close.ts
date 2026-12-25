import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_GOAL_CONTROL_COPY } from '#shared/agent-session/view/agent-session-goal-control-copy'
import { markStructuredQueueReopen } from '../delivery/structured-agent-session-queued-pause'
import type {
  StructuredAgentSessionHostSession,
  StructuredAgentSessionProviderChild
} from '../host/structured-agent-session-host-types'
import { providerChildExitProven } from '../host/structured-agent-session-provider-child'
import type { AgentSessionCloseObserver } from '../providers/structured-agent-session-adapter-stop'
import { writeStructuredAgentSessionStopNote } from '../termination/structured-agent-session-stop-unconfirmed-note'
import type { StructuredAgentSessionMutationContext } from './structured-agent-session-mutation-context'
import type { AgentSessionTurnContext } from './structured-agent-session-turns'

/** Writer retirement alone cannot confirm that the commands shown in the dialog stopped. */
export async function closeReviewedSwitchSource(
  context: StructuredAgentSessionMutationContext,
  ctx: AgentSessionTurnContext,
  session: StructuredAgentSessionHostSession,
  child: StructuredAgentSessionProviderChild,
  operationId: string,
  onlyIf: () => boolean
): Promise<boolean> {
  const id = ctx.sessionId
  let verified = false
  let uncertain = false
  const observeClose: AgentSessionCloseObserver = (evidence) => {
    if (!evidence) {
      return
    }
    if (evidence.deathEvidenceKind || evidence.outcomeLost) {
      uncertain = true
    }
    if (evidence.root !== undefined || evidence.workload !== undefined) {
      if (evidence.root === 'exited' && evidence.workload === 'exited') {
        verified = true
      } else {
        uncertain = true
      }
    }
  }
  let attempted = false
  let complete = false
  try {
    await context.stopAgent(id, {
      cause: 'evict',
      evictedBy: 'agent-switch',
      resting: true,
      onlyIf: () => {
        attempted = onlyIf()
        return attempted
      },
      observeClose
    })
    if (
      !attempted ||
      context.sessions.get(id) !== session ||
      session.child !== null ||
      !providerChildExitProven(session, child)
    ) {
      return false
    }
    const observed = child.exitObservation?.().close
    observeClose({ ...observed?.processExit, deathEvidenceKind: observed?.deathEvidenceKind })
    const ended = session.lastEndedChild
    complete =
      verified &&
      !uncertain &&
      !child.outcomeLost &&
      !ended?.outcomeLost &&
      !ended?.deathEvidenceKind
    // The retired owner cannot publish another frame. Unverified work gets a separate durable warning.
    if (context.childWorkOpen(id)) {
      context.publishChildWork(id, [{ type: 'session-ended', observedAt: context.now() }])
    }
    return complete
  } finally {
    // Exit also schedules a drain. Install the hold before releasing this session's mutation lane.
    if (
      attempted &&
      !complete &&
      child.close?.evictedBy === 'agent-switch' &&
      context.sessions.get(id) === session
    ) {
      await markStructuredQueueReopen(id, ctx.journal, ctx.fence, ctx.logger, 'close')
      await writeStructuredAgentSessionStopNote(
        ctx,
        operationId,
        {
          kind: 'status',
          tone: 'warning',
          text: AGENT_SESSION_GOAL_CONTROL_COPY.switchUnconfirmed
        },
        AGENT_JOURNAL_THREAD_SCOPE
      )
      ctx.publish()
    }
  }
}
