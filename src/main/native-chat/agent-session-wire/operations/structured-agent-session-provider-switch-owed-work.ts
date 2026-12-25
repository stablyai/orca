// Determine whether child work or owed wake-ups block an in-chat harness switch.

import { agentSessionLeaseOwnerVerdict } from '../../../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import { agentSessionRunLaunchFence } from '../../../../shared/agent-session/lifecycle/agent-session-run-placement'
import type { AgentChildWorkView } from '../../../../shared/agent-status/child-work/agent-status-child-work-view'
import type { StructuredAgentSessionHostSession } from '../host/structured-agent-session-host-types'
import { structuredAgentSessionChildOwesWakeUp } from '../recovery/structured-agent-session-outgrown-child'
import type { StructuredAgentSessionMutationContext } from './structured-agent-session-mutation-context'

type ProviderSwitchStoreContext = {
  deps: Pick<StructuredAgentSessionMutationContext['deps'], 'store' | 'agents'>
}
type ProviderSwitchChildWorkContext = Pick<StructuredAgentSessionMutationContext, 'readChildWork'> &
  ProviderSwitchStoreContext

/** An exited agent, or one that never wakes itself, cannot run the turn its settled child work waits for. */
export function wakeUpChildWork(
  context: ProviderSwitchChildWorkContext,
  sessionId: string,
  session: StructuredAgentSessionHostSession
): AgentChildWorkView[] | undefined {
  const agent = context.deps.agents.definition(session.params.provider)
  if (agent?.wakesOnBackgroundExit === 'none') {
    return undefined
  }
  const record = session.child === null ? context.deps.store.getRecord(sessionId) : null
  return record && agentSessionLeaseOwnerVerdict(record.lease) === 'exited'
    ? undefined
    : context.readChildWork(
        sessionId,
        agent?.silentCommandStops ? 'omit-confirmed-stops' : undefined
      )
}

/** A live child that hit a usage limit or signed out cannot finish in-process subagents or run wake-ups. */
async function liveChildSpent(
  context: ProviderSwitchStoreContext,
  sessionId: string,
  session: StructuredAgentSessionHostSession
): Promise<boolean> {
  const { child } = session
  if (!child || child.phase === 'starting' || child.close) {
    return false
  }
  const facts = await session.journal.reads.outgrownChild({
    fence: child.fence,
    launchFence: agentSessionRunLaunchFence(context.deps.store.getRecord(sessionId), child.fence)
  })
  return session.child === child && !child.close && (facts.usageLimited || facts.signedOut)
}

export async function childWorkOpenForProviderSwitch(
  context: Pick<StructuredAgentSessionMutationContext, 'childWorkOpen'> &
    ProviderSwitchStoreContext,
  sessionId: string,
  session: StructuredAgentSessionHostSession
): Promise<boolean> {
  return (
    context.childWorkOpen(sessionId) &&
    (context.childWorkOpen(sessionId, 'non-agent') ||
      !(await liveChildSpent(context, sessionId, session)))
  )
}

export async function childWorkOwesWakeUpForProviderSwitch(
  context: ProviderSwitchChildWorkContext,
  sessionId: string,
  session: StructuredAgentSessionHostSession,
  newestTurnCompletedAt: number | undefined
): Promise<boolean> {
  const wake = await providerSwitchWakeUpCheck(context, sessionId, session, newestTurnCompletedAt)
  return wake.owed
}

/** Re-read settled work at close time. The caller guards the journal and child across the wait. */
export async function providerSwitchWakeUpCheck(
  context: ProviderSwitchChildWorkContext,
  sessionId: string,
  session: StructuredAgentSessionHostSession,
  newestTurnCompletedAt: number | undefined
): Promise<{ owed: boolean; recheck: () => boolean }> {
  const pending = () =>
    structuredAgentSessionChildOwesWakeUp(
      newestTurnCompletedAt,
      wakeUpChildWork(context, sessionId, session)
    )
  const settled = pending()
  const spent = settled && (await liveChildSpent(context, sessionId, session))
  return { owed: settled && !spent, recheck: () => !spent && pending() }
}
