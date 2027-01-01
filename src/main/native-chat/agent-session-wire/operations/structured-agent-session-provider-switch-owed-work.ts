// Determine whether child work or owed wake-ups block an in-chat harness switch.

import { agentSessionLeaseOwnerVerdict } from '#shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import { providerRelayRunLiveness } from '../../../provider-relay/app-provider-relays'
import {
  agentSessionRunLaunchFence,
  agentSessionRunPlacement
} from '#shared/agent-session/lifecycle/agent-session-run-placement'
import type { AgentChildWorkView } from '#shared/agent-status/child-work/agent-status-child-work-view'
import type { StructuredAgentSessionHostSession } from '../host/structured-agent-session-host-types'
import {
  noteRefusedModels,
  structuredAgentSessionChildOwesWakeUp,
  structuredAgentSessionChildOwesWork
} from '../recovery/structured-agent-session-outgrown-child'
import { retainedStructuredAgentSessionWork } from '../delivery/structured-agent-session-outgrown-retirement'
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

/** Messages for a model Claude refused wait while its work holds up the newer Claude. */
export async function holdRefusedModels(
  context: StructuredAgentSessionMutationContext,
  sessionId: string
): Promise<readonly string[] | undefined> {
  const session = context.sessions.get(sessionId)
  const queue = session?.journal.queuedMessages
  if (queue) {
    queue.heldModels = await readHeldModels(context, sessionId, session)
  }
  return queue?.heldModels
}

const replayDrains = new WeakSet<Promise<void>>()

async function readHeldModels(
  context: StructuredAgentSessionMutationContext,
  sessionId: string,
  { child, journal, params }: StructuredAgentSessionHostSession
): Promise<readonly string[]> {
  if (params.provider !== 'claude' || child?.close) {
    return []
  }
  const record = context.deps.store.getRecord(sessionId)
  // Unknown never holds: nothing would say when to let the message go.
  const newer = async (version?: string) => {
    const cwd =
      record && child?.phase !== 'ready'
        ? (record.launchDirectory ??
          (await context.deps.createWorkspacePathResolver?.()(record.location.workspaceId)))
        : undefined
    const chat = { sessionId, provider: params.provider }
    return (await context.deps.adapter.newerCliInstalled?.(chat, { version, cwd })) === true
  }
  if (!child) {
    // A manual Send can arrive before the kept agent publishes its background work.
    const run = record && agentSessionRunPlacement(record)
    if (!record || run?.kind !== 'relayed' || run.rootExited || run.outcomeLost) {
      return []
    }
    const { refusedModels: saved = [], refusedCliVersion } = await journal.reads.outgrownChild({
      fence: run.fence + 1,
      launchFence: run.launchFence ?? run.fence,
      readSavedRefusals: true
    })
    return saved.length &&
      (await newer(refusedCliVersion)) &&
      (await providerRelayRunLiveness(record)) === 'kept'
      ? saved
      : []
  }
  const launchFence = agentSessionRunLaunchFence(record, child.fence)
  const starting = child.phase === 'starting'
  // Saved refusals are otherwise read by the next send, which this work would hold.
  if (
    starting ||
    context.childWorkOpen(sessionId) ||
    structuredAgentSessionChildOwesWakeUp(undefined, context.readChildWork(sessionId)) ||
    (launchFence < child.fence && !child.refusedModels)
  ) {
    const read = { fence: child.fence, launchFence, readSavedRefusals: !child.refusedModels }
    noteRefusedModels(child, await journal.reads.outgrownChild(read))
  }
  const refused = child.refusedModels ?? []
  const work = retainedStructuredAgentSessionWork(context, sessionId)
  if (!refused.length) {
    return []
  }
  const replay = context.deps.adapter.pendingReplay?.(sessionId)
  if (
    !(starting || replay || (await structuredAgentSessionChildOwesWork(work))) ||
    !(await newer(child.refusedCliVersion))
  ) {
    return []
  }
  if (replay && !replayDrains.has(replay)) {
    replayDrains.add(replay)
    void replay.then(() => context.wakeQueuedDrain?.(sessionId))
  }
  return refused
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
  return session.child === child && !child.close && (!!facts.limitedTurn || facts.signedOut)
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
