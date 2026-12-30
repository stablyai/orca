// Determine whether child work or owed wake-ups block an in-chat harness switch.

import { agentSessionLeaseOwnerVerdict } from '#shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import { providerRelayRunLiveness } from '../../../provider-relay/app-provider-relays'
import {
  agentSessionRunLaunchFence,
  agentSessionRunPlacement
} from '#shared/agent-session/lifecycle/agent-session-run-placement'
import type { AgentChildWorkView } from '#shared/agent-status/child-work/agent-status-child-work-view'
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
  if (context.deps.agents.definition(session.params.provider)?.wakesOnBackgroundExit === 'none') {
    return undefined
  }
  const record = session.child === null ? context.deps.store.getRecord(sessionId) : null
  return record && agentSessionLeaseOwnerVerdict(record.lease) === 'exited'
    ? undefined
    : context.readChildWork(sessionId)
}

/** Keep the card until the old Claude can retire, including its last background wake-up. */
export async function claudeReplacementWaits(
  context: StructuredAgentSessionMutationContext,
  sessionId: string
): Promise<boolean> {
  const session = context.sessions.get(sessionId)
  if (session?.params.provider !== 'claude' || session.child?.close) {
    return false
  }
  const { child, journal } = session
  const record = context.deps.store.getRecord(sessionId)
  if (!child) {
    // A manual Send can arrive before the kept agent publishes its background work.
    const run = record && agentSessionRunPlacement(record)
    if (!record || run?.kind !== 'relayed' || run.rootExited || run.outcomeLost) {
      return false
    }
    const prior = await journal.reads.outgrownChild({
      fence: run.fence,
      launchFence: run.launchFence,
      restoring: true
    })
    return prior.modelTooOld === true && (await providerRelayRunLiveness(record)) !== 'gone'
  }
  const open = context.childWorkOpen(sessionId)
  const work = () => wakeUpChildWork(context, sessionId, session)
  if (open && child.cliTooOld) {
    return true
  }
  if (
    !open &&
    child.phase !== 'starting' &&
    !structuredAgentSessionChildOwesWakeUp(undefined, work())
  ) {
    return false
  }
  const facts = await journal.reads.outgrownChild({
    fence: child.fence,
    launchFence: agentSessionRunLaunchFence(record, child.fence)
  })
  if (session.child !== child || child.close || !(child.cliTooOld || facts.modelTooOld)) {
    return false
  }
  child.cliTooOld = true
  return (
    child.phase === 'starting' ||
    context.childWorkOpen(sessionId) ||
    structuredAgentSessionChildOwesWakeUp(facts.newestTurnCompletedAt, work())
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
  return (
    structuredAgentSessionChildOwesWakeUp(
      newestTurnCompletedAt,
      wakeUpChildWork(context, sessionId, session)
    ) && !(await liveChildSpent(context, sessionId, session))
  )
}
